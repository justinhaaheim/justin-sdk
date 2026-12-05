/**
 * `thread spawn` (home-base-yukaf.7, decision D-SPAWN, route a of ask
 * aasbl.18): open a new cmux workspace in a chosen directory, running a fresh
 * `claude`, with Remote Control when asked. Justin runs it through the
 * `/spawn-session` skill from a session he reaches on his phone, so he can
 * start a new local session while he is away from the Mac.
 *
 * - It reuses respawn.ts's rules: the socket is CMUX_SOCKET_PATH or cmux's
 *   last-socket-path file, a `cmux ping` comes first, and an unreachable cmux
 *   is a refusal (exit 2) that prints the sandbox setting. `new-workspace
 *   --command` TYPES the command into the new pane's zsh, so every word goes
 *   through zshWord.
 * - The workspace is named sessionName(repoTag, title), the same "[TAG] title"
 *   the inbox and `thread open` use, cut to 80 characters, with the tag from the
 *   resolver the inbox uses (resolveRepoTag). With --continues the name also
 *   carries that session's marks plus one handoff (home-base-6n7my.2 D9).
 * - Without --continues, the name carries the new chain's name from launch,
 *   "[TAG][Agnes III] <title>" (home-base-9fp8c.2, D3 of home-base-9fp8c),
 *   wherever the target repo's capture names chains (sessionBeads,
 *   nameWorkspaces and chainNames all on there) and the SDK installed there
 *   can claim the name (chain-name-claim.ts reads its source for the
 *   variable; home-base-9fp8c.5). Where it cannot, or that cannot be read,
 *   it opens unmarked and the Chain name line says why. Just before new-workspace,
 *   after the gate, the ping and the kickoff file, it reserves the name in
 *   the chain-name registry under `<stamp>-<random>` and types
 *   JUSTIN_SDK_CHAIN_NAME_RESERVATION=<id> before `claude`; the session's
 *   capture claims that name for its bead. A registry that cannot be read,
 *   locked or appended to opens the session without a mark, and the output
 *   says why. A spawn that fails after reserving leaves the name used. The
 *   dry run reserves nothing: it shows `<chain name>` where the name goes,
 *   and checks the typed-command limit with the longest name a reservation
 *   could give.
 * - Every spawned session starts in auto mode: `claude --permission-mode auto`,
 *   whatever the repo's own settings say, with no knob (home-base-v8z8d.3,
 *   Justin 2026-11-11: "Yes, always in Auto.").
 * - The same name always goes to `claude --name <name>`, and with
 *   --remote-control to `claude --remote-control <name>`, so the Claude app
 *   lists the session under the name this command prints. Measured 2026-10-18 against code.claude.com/docs/en/remote-control:
 *   a name passed to --remote-control is the first source of the session's
 *   title, and without one Claude Code makes one up from the hostname.
 * - The kickoff is never typed (home-base-8vywn). A typed line is cut at
 *   1,024 bytes, and a 1,088-byte spawn command arrived cut, never ran, and
 *   was still reported as opened. The kickoff goes to a file under XDG state,
 *   <XDG_STATE_HOME>/justin-sdk/spawn-kickoffs/<stamp>-<random>.md, which is
 *   kept as the record of what the session was asked; the typed command reads
 *   it back as claude's prompt with `"$(command cat -- <path>)"`. A command
 *   that would still reach TYPED_COMMAND_BYTE_LIMIT (a long --model, say) is
 *   refused with exit 2 before cmux is touched, --dry-run included.
 * - "Opened" means claude was seen running (home-base-edf4y). On 2026-11-02 a
 *   cut command left the tab at a zsh prompt while spawn said "Opened". After
 *   cmux confirms the workspace and its name is recorded, the new tab is
 *   looked up (readSoleSurfaceOfWorkspace: new-workspace names no tab, and a
 *   read-screen without --surface reads the CALLER's tab) and read with the
 *   handoff successor's screen check, waitForSuccessor, with its limits
 *   (about 20 s). Claude Code's input box is exit 0. A dialog (folder trust,
 *   say) is exit 1 at once, reported with the screen and never answered. No
 *   input box in time, or no tab to read, is exit 1 with the last screen or
 *   why it could not be read. Exit 1 then has two meanings, told apart by
 *   their first line: "cmux did not confirm a new workspace" (nothing is
 *   known to be open) and "a workspace WAS opened" (it names the workspace and
 *   says not to run spawn again, since that opens a second session).
 *   Unverified until a live run: whether read-screen reads a workspace opened
 *   with --focus false and never selected.
 * - --dry-run prints the plan, the kickoff file's path and the typed command's
 *   length, writes nothing and touches no cmux. A real run writes the kickoff
 *   file only after cmux answered its ping. A sandboxed first try fails on the
 *   ping and is retried with the sandbox off (the mayor's routine); written
 *   earlier, the file would fail first, because Justin's sandbox settings
 *   (2026-11-03) allow no writes to ~/.local/state/justin-sdk, and that
 *   refusal is not one the mayor retries.
 * - The route b alternative, a persistent `claude remote-control` server, is
 *   home-base-pa2s and is not built here.
 * - Privacy (home-base-eckbt D1, D2): when the session running it is private
 *   (privacy.ts's verdict for CLAUDE_CODE_SESSION_ID, unknown counting as
 *   private), the new session is private too. Its id is chosen here, marked
 *   private after the ping and before anything is typed, and typed as
 *   `claude --session-id <uuid>`, so its capture and the backfill find the
 *   mark from its first prompt. A mark that cannot be written is exit 2 and
 *   nothing opens. A public launcher, or none, types exactly what it did
 *   before. --dry-run marks nothing and says what a real run would mark.
 * - Access (home-base-11ya7.9): it refuses with exit 2, before anything else
 *   and with --dry-run too, unless componentConfig.thread.spawn.allowed is on
 *   in the repo it runs in. Only home-base turns it on, for the mayor.
 */

import type {Field} from '../cli-style';
import type {CmuxRunner} from './cmux';
import type {HandoffPermissionMode} from './defaults';
import type {ChainReaders} from './handoff-chain';
import type {EnvLike} from './paths';
import type {SessionMarks} from './session-name';

import {randomBytes, randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';

import {findBeadsWorkspace} from '../beads/br';
import {
  fieldLines,
  outputStyle,
  sectionHeader,
  stepColumn,
  wrapHanging,
} from '../cli-style';
import {xdgStateHome} from '../health-notices';
import {oneLine} from './ask-format';
import {chainNameText} from './chain-name';
import {chainNameClaimVerdict} from './chain-name-claim';
import {chainNamesKnob, chainNamesPath, reserveChainName} from './chain-names';
import {
  cmuxArgv,
  readSoleSurfaceOfWorkspace,
  realCmuxRunner,
  resolveCmuxBinary,
} from './cmux';
import {primaryCheckoutOf, resolveRepoTag, resolveThreadConfig} from './config';
import {handoffNumberOf, successorMarks} from './handoff-number';
import {
  quoteScreen,
  SUCCESSOR_POLL_MS,
  SUCCESSOR_TIMEOUT_MS,
  waitForSuccessor,
} from './handoff-successor';
import {childPrivacy, childPrivacyText, markChildPrivate} from './privacy';
import {
  kickoffFileWord,
  liveSocketPath,
  socketSettingsJson,
  TYPED_COMMAND_BYTE_LIMIT,
  typedCommandBytes,
  typedCommandTooLong,
  zshWord,
} from './respawn';
import {
  CHAIN_NAME_RESERVATION_ENV,
  CONTINUES_ENV,
  SID_LABEL_PREFIX,
  SPAWN_KICKOFF_ENV,
  SPAWNED_BY_SESSION_ENV,
} from './session-bead';
import {realHandoffNumberReaders} from './session-handoff';
import {NO_MARKS, SESSION_NAME_LIMIT, sessionName} from './session-name';
import {sessionIdFrom} from './session-select';
import {spawnGate, spawnUsageUnknownValue} from './spawn-gate';
import {checkKickoffHolders, holdersRefusalLines} from './spawn-holders';
import {EFFORT_LEVELS_TEXT, isEffortLevel} from './transcript-model';
import {describeNewWorkspaceRecord, recordNewWorkspace} from './workspace-name';

export interface SpawnOptions {
  /**
   * `--anyway` (home-base-5uu56.2.4): start even when the already-held check
   * finds the kickoff's work held by another session. Only on Justin's go.
   */
  anyway?: boolean;
  /**
   * `--continues <bead>` (home-base-npbse.1.2): the session this one continues,
   * typed as JUSTIN_SDK_CONTINUES. The new session's own repo decides, through
   * its autoPickup knob, whether anything reads it.
   */
  continues?: string | null;
  /** Where a relative <dir> is resolved from (default: process.cwd()). */
  cwd?: string;
  /** The directory the new session starts in, as typed (`~` allowed). */
  dir: string | null;
  dryRun: boolean;
  /** `claude --effort` (home-base-en116 D5); absent or null: claude's own default. */
  effort?: null | string;
  env?: EnvLike;
  /**
   * The first prompt, handed to `claude` as its positional argument so the
   * session starts working with no keystroke (the respawn.ts pattern). It is
   * written to the kickoff file and read back by the typed command, never
   * typed itself (home-base-8vywn). null: the session opens on an empty
   * prompt.
   */
  kickoff: string | null;
  /**
   * `claude --model`; null: claude's own default. A spawn starts new work, so
   * unlike a handoff it does not inherit the caller's model (home-base-en116 D7).
   */
  model: string | null;
  /** The title after the tag and any marks; null: "new session <dir basename>". */
  name: string | null;
  /** The kickoff file's timestamp (default: now). */
  now?: Date;
  /** Start claude with --remote-control <workspace name>. */
  remoteControl: boolean;
}

export interface SpawnDeps {
  /** The screen check's clock, in ms (home-base-edf4y D1, as the handoff's). */
  clock: () => number;
  /**
   * The handoff gate (home-base-mbnjv.2, C4): `go` goes on, naming any unknown
   * usage reading it let through (home-base-kj353); `stop` is returned as is.
   */
  gate: typeof spawnGate;
  /** The already-held check (home-base-5uu56.2.4), behind its knob. */
  holders: typeof checkKickoffHolders;
  /**
   * home-base-eckbt D2: the id a private launcher's new session gets
   * (randomUUID unless injected).
   */
  newSessionId: () => string;
  /** What --continues reads for its marks; the real ones read through br. */
  numberReaders: ChainReaders;
  run: CmuxRunner;
  /**
   * The screen check's limits: the handoff's SUCCESSOR_POLL_MS and
   * SUCCESSOR_TIMEOUT_MS unless injected (tests shorten them).
   */
  screenPollMs: number;
  screenTimeoutMs: number;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Exit 0 opened and claude seen running in it (or a dry run) · 1 cmux did not
 * confirm a workspace, or one opened and claude was not seen running in it ·
 * 2 refused · 3 refused by the handoff gate · 4 deferred: cmux too slow to
 * decide.
 */
export interface SpawnResult {
  exitCode: 0 | 1 | 2 | 3 | 4;
  lines: string[];
}

function stop(exitCode: 1 | 2, text: string): SpawnResult {
  const verb = exitCode === 2 ? 'refused' : 'failed';
  return {exitCode, lines: [`thread spawn: ${verb}: ${text}`]};
}

/**
 * What the second kind of exit 1 tells the caller (home-base-edf4y D3): a
 * workspace exists, so a second run opens a second session.
 */
export const SPAWN_NOT_CONFIRMED_INSTRUCTIONS = [
  'Do not run thread spawn again: that opens a second session.',
  'Look at the workspace named above: it is still open in cmux, so Justin can find it there and close it or answer what it shows.',
] as const;

/** The screen check's outcome: the handoff's, or no tab to read. */
type NewTabScreen =
  | Awaited<ReturnType<typeof waitForSuccessor>>
  | {kind: 'noTab'; reason: string};

/**
 * home-base-edf4y D1: read the new workspace's one tab with the handoff
 * successor's own screen check (waitForSuccessor, D7 of epic home-base-mbnjv),
 * with its limits. Read-only: it sends no key and types nothing. The tab is
 * looked up once; a failed lookup is reported as no tab, never retried into a
 * guess. The read uses the workspace uuid and the tab's ref, the form the
 * handoff reads its successor with (or the tab's uuid when the tree carries no
 * ref, the form the handoff gate reads its caller with).
 */
async function readNewTab(input: {
  clock: () => number;
  pollMs: number;
  run: CmuxRunner;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
  workspace: string;
}): Promise<{screen: NewTabScreen; tab: string | null}> {
  const found = await readSoleSurfaceOfWorkspace(input.run, input.workspace);
  if (found.kind !== 'found') {
    return {screen: {kind: 'noTab', reason: found.reason}, tab: null};
  }
  const tab = found.surfaceRef ?? found.surfaceId;
  const screen = await waitForSuccessor({
    clock: input.clock,
    pollMs: input.pollMs,
    run: input.run,
    sleep: input.sleep,
    surfaceRef: tab,
    timeoutMs: input.timeoutMs,
    workspaceId: found.workspaceId,
  });
  return {screen, tab};
}

/**
 * home-base-edf4y D2 and D3: the exit 1 for a workspace that opened while
 * claude was not seen running in it. In order: the workspace WAS opened (its
 * id and name), claude was not seen running in it and why, the screen, then
 * SPAWN_NOT_CONFIRMED_INSTRUCTIONS. It never begins with "Opened", and its
 * first line tells it apart from "cmux did not confirm a new workspace".
 */
function notConfirmed(input: {
  name: string;
  ref: string;
  screen: Exclude<NewTabScreen, {kind: 'started'}>;
  workspaceId: string | null;
}): SpawnResult {
  const {screen} = input;
  const id =
    input.workspaceId == null
      ? input.ref
      : `${input.ref} (${input.workspaceId})`;
  const lines = [
    `thread spawn: failed: a workspace WAS opened: ${id} "${input.name}".`,
  ];
  let shown: string[] = [];
  if (screen.kind === 'dialog') {
    lines.push(
      `Claude was not seen running in it: the new tab is waiting on ${screen.label}. Nothing was answered and no key was sent: Justin answers it on the Mac.`,
    );
    shown = ['The screen:', '', ...quoteScreen(screen.text)];
  } else if (screen.kind === 'timedOut') {
    const seconds = Math.round(screen.waitedMs / 1000);
    lines.push(
      `Claude was not seen running in it within ${seconds} s: ${screen.why}.`,
    );
    if (screen.last.kind === 'read') {
      shown = ['The last screen:', '', ...quoteScreen(screen.last.text)];
    }
  } else {
    lines.push(
      `Claude was not seen running in it: its tab could not be found to read its screen: ${screen.reason}.`,
    );
  }
  if (shown.length > 0) lines.push('', ...shown);
  lines.push('', ...SPAWN_NOT_CONFIRMED_INSTRUCTIONS);
  return {exitCode: 1, lines};
}

/** What a spawn refused for want of the knob tells the calling Claude. */
export const SPAWN_NOT_ALLOWED_INSTRUCTIONS = [
  'Only the home-base mayor starts sessions in other projects. Here, file the work as a bead and tell Justin in your report.',
  'This refusal is final: do not retry from another directory, and do not start a session another way.',
] as const;

/**
 * home-base-11ya7.9: null when componentConfig.thread.spawn.allowed is on in
 * the repo `cwd` is in; otherwise the exit-2 refusal. It is read the way the
 * spawn gate reads its knob (resolveThreadConfig, so the nearest
 * justin-sdk.config.json above cwd), so one repo's config decides both. Any
 * config problem is printed with it: a file that fails validation contributes
 * nothing, and the knob must not read as off with nothing saying why.
 */
export function spawnNotAllowed(cwd: string, env: EnvLike): SpawnResult | null {
  const config = resolveThreadConfig({cwd, env});
  if (config.spawn.allowed) return null;
  const source = config.spawn.allowedSource;
  const state =
    source === 'default'
      ? 'is not set (default false)'
      : `is false in the ${source} config`;
  const lines = [
    `thread spawn: refused: componentConfig.thread.spawn.allowed ${state} for ${config.projectRoot}. Nothing was opened.`,
    '',
    ...SPAWN_NOT_ALLOWED_INSTRUCTIONS,
  ];
  if (config.problems.length > 0) {
    lines.push('', 'Config problems:');
    for (const problem of config.problems) lines.push(`- ${problem}`);
  }
  return {exitCode: 2, lines};
}

/** `~` and `~/…` become the home directory; anything else is resolved from cwd. */
export function resolveSpawnDir(dir: string, cwd: string, env: EnvLike) {
  const home = env.HOME ?? homedir();
  if (dir === '~') return home;
  if (dir.startsWith('~/')) return join(home, dir.slice(2));
  return resolve(cwd, dir);
}

type DirCheck =
  | {kind: 'directory'}
  | {kind: 'missing'}
  | {kind: 'notDirectory'}
  | {kind: 'unreadable'; reason: string};

function checkDir(path: string): DirCheck {
  try {
    return statSync(path).isDirectory()
      ? {kind: 'directory'}
      : {kind: 'notDirectory'};
  } catch (error) {
    const code = (error as {code?: unknown}).code;
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? {kind: 'missing'}
      : {kind: 'unreadable', reason: String(error)};
  }
}

/**
 * F9 (home-base-yukaf.14): has Claude Code's folder-trust dialog been
 * accepted for `dir`? Claude Code records it in ~/.claude.json (or
 * $CLAUDE_CONFIG_DIR/.claude.json) as projects[<absolute dir>]
 * .hasTrustDialogAccepted (the mechanism home-base-pa2s recorded). Read only:
 * this never edits the file. Only the exact directory is looked up; whether
 * Claude Code also honours a trusted PARENT folder is not verified, so a
 * worktree or a sub-folder may warn when no prompt will show (noise, the
 * safe direction).
 */
export type TrustCheck =
  | {kind: 'notTrusted'; path: string}
  | {kind: 'trusted'}
  | {kind: 'unknown'; reason: string};

export function claudeJsonPath(env: EnvLike): string {
  const configDir = env.CLAUDE_CONFIG_DIR;
  return configDir != null && configDir !== ''
    ? join(configDir, '.claude.json')
    : join(env.HOME ?? homedir(), '.claude.json');
}

export function checkFolderTrust(dir: string, env: EnvLike): TrustCheck {
  const path = claudeJsonPath(env);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    const code = (error as {code?: unknown}).code;
    // No file at all: Claude Code has trusted nothing on this machine yet.
    if (code === 'ENOENT') return {kind: 'notTrusted', path};
    return {
      kind: 'unknown',
      reason: `${path} could not be read: ${String(error)}`,
    };
  }
  if (parsed == null || typeof parsed !== 'object') {
    return {kind: 'unknown', reason: `${path} is not a JSON object`};
  }
  const projects = (parsed as {projects?: unknown}).projects;
  if (projects != null && typeof projects !== 'object') {
    return {
      kind: 'unknown',
      reason: `${path} has a projects field that is not an object`,
    };
  }
  const entry = (projects as Record<string, unknown> | undefined)?.[dir];
  const accepted =
    entry != null && typeof entry === 'object'
      ? (entry as {hasTrustDialogAccepted?: unknown}).hasTrustDialogAccepted
      : undefined;
  return accepted === true ? {kind: 'trusted'} : {kind: 'notTrusted', path};
}

/** The warning `thread spawn` prints for a folder that is not trusted, or null. */
export function trustWarning(check: TrustCheck): string | null {
  if (check.kind === 'trusted') return null;
  if (check.kind === 'unknown') {
    return `⚠️ Could not check whether Claude Code trusts this folder (${check.reason}). If it does not, the new session shows a trust prompt you must answer on the Mac.`;
  }
  return `⚠️ This folder has not been trusted yet (${check.path} has no hasTrustDialogAccepted for it): the new session will show a trust prompt you must answer on the Mac, unless Claude Code trusts it through a parent folder.`;
}

/**
 * F8 (home-base-yukaf.14): the window the new workspace goes to. cmux's own
 * default (`new-workspace --help`, cmux 2026-10-18) is the CALLER's window.
 * CMUX_WINDOW_ID, when set, is passed as --window so the target is explicit;
 * measured 2026-10-18 inside a cmux pane, cmux sets CMUX_WORKSPACE_ID,
 * CMUX_SURFACE_ID, CMUX_PANEL_ID and CMUX_TAB_ID but NOT CMUX_WINDOW_ID, so
 * the usual case is cmux's default, and the output says which.
 */
export function spawnWindow(env: EnvLike): {
  args: string[];
  text: string;
} {
  const window = env.CMUX_WINDOW_ID?.trim() ?? '';
  if (window !== '') return {args: ['--window', window], text: window};
  const workspace = env.CMUX_WORKSPACE_ID?.trim() ?? '';
  return {
    args: [],
    text:
      workspace === ''
        ? "cmux's default (CMUX_WINDOW_ID is not set, and this does not run in a cmux pane)"
        : `cmux's default: the window of the workspace this runs in (${workspace}); CMUX_WINDOW_ID is not set`,
  };
}

/**
 * "[TAG] <name>" or "[TAG] new session <dir basename>", at most 80 characters.
 * With `marks` (home-base-6n7my.2 D9, for --continues) the marks go around the
 * tag, the same as every other launch name.
 */
export function spawnWorkspaceName(
  dir: string,
  name: string | null,
  env: EnvLike,
  marks: SessionMarks = NO_MARKS,
): string {
  const repo = basename(primaryCheckoutOf(dir));
  const tag = resolveRepoTag({checkout: dir, env, repo});
  return sessionName(tag, name ?? `new session ${basename(dir)}`, marks);
}

/** The br readers `--continues` reads its bead with: the new dir's, then cwd's. */
export function spawnReaders(input: {
  cwd: string;
  dir: string;
  env: EnvLike;
}): ChainReaders {
  const fallbackDbs = [input.dir, input.cwd].flatMap((from) => {
    const space = findBeadsWorkspace(from);
    return space.kind === 'found' ? [space.db] : [];
  });
  return realHandoffNumberReaders({env: input.env, fallbackDbs});
}

/**
 * home-base-eckbt.1 D1, D2: the session a `--continues <bead>` spawn
 * continues, from that bead's `sid:` label, so its privacy is a source of the
 * new session's, as the session handed off is for `thread handoff`. A bead
 * that cannot be read, or that names no session, is `unknown`: the new
 * session is then private (privacy.ts D3).
 */
export type ContinuedSession =
  | {kind: 'found'; sessionId: string}
  | {kind: 'unknown'; reason: string};

export function continuedSession(
  continues: string,
  readers: ChainReaders,
): ContinuedSession {
  const read = readers.showBead(continues);
  if (read.kind !== 'found') {
    return {
      kind: 'unknown',
      reason: `the bead it continues, ${continues}, could not be read (${read.reason})`,
    };
  }
  const sids = [
    ...new Set(
      read.labels
        .filter((label) => label.startsWith(SID_LABEL_PREFIX))
        .map((label) => label.slice(SID_LABEL_PREFIX.length))
        .filter((id) => id !== ''),
    ),
  ];
  const [only] = sids;
  if (sids.length !== 1 || only == null) {
    return {
      kind: 'unknown',
      reason: `the bead it continues, ${continues}, names ${sids.length === 0 ? 'no session' : `${sids.length} sessions`} (its ${SID_LABEL_PREFIX} labels)`,
    };
  }
  return {kind: 'found', sessionId: only};
}

/**
 * The marks of a session started with `--continues <bead>`: that bead's number
 * plus 1, and its mayor label (home-base-6n7my.2 D9). A bead that cannot be read
 * gives `[#?]`: this session is known to continue another, so it must not read as
 * a first session.
 */
export function spawnMarks(input: {
  continues: null | string;
  cwd: string;
  dir: string;
  env: EnvLike;
  readers?: ChainReaders;
}): SessionMarks {
  const {continues, env} = input;
  if (continues == null) return NO_MARKS;
  const readers = input.readers ?? spawnReaders(input);
  const read = readers.showBead(continues);
  if (read.kind !== 'found') return {handoff: 'unknown', mayor: false};
  const {labels} = read;
  return successorMarks(
    labels,
    handoffNumberOf({id: continues, labels}, readers),
    // home-base-l2ejg.11: a session that continues another keeps its name.
    {chainNames: chainNamesKnob(input.dir, env)},
  );
}

/** A spawn's UTC stamp, `20261103T210405Z`: the kickoff file's and the reservation's. */
export function spawnStamp(now: Date): string {
  return now
    .toISOString()
    .replace(/\.\d+Z$/u, 'Z')
    .replaceAll(/[-:]/gu, '');
}

/**
 * home-base-8vywn: where a spawn's kickoff is written,
 * <XDG_STATE_HOME or ~/.local/state>/justin-sdk/spawn-kickoffs/<stamp>-<suffix>.md,
 * the stamp in UTC (20261103T210405Z). The file is kept: it records what the
 * new session was asked, and nothing deletes it.
 */
export function spawnKickoffPath(
  env: EnvLike,
  now: Date,
  suffix: string,
): string {
  const name = `${spawnStamp(now)}-${suffix}.md`;
  return join(xdgStateHome(env), 'justin-sdk', 'spawn-kickoffs', name);
}

/**
 * What the dry run shows where a real run puts the reserved chain name
 * (home-base-9fp8c.2): `[TAG][<chain name>] <title>`.
 */
export const CHAIN_NAME_PLACEHOLDER = '<chain name>';

/** One spawn's names, typed command and cmux call, for one chain name. */
export interface SpawnPlan {
  command: string;
  spawnArgs: string[];
  workspaceName: string;
}

/**
 * home-base-9fp8c.2 (E): the plan whose typed command is the longest over
 * every chain name a reservation could give, and over none (a reservation
 * that failed opens without a mark). A chain name is ASCII letters and
 * spaces, one byte each however it is quoted, so its length alone decides the
 * bytes; the name is cut at SESSION_NAME_LIMIT, so no name longer than that
 * types more. A dry run and a real run both check this one, before anything
 * is reserved, so a real run never types more than the dry run passed.
 */
export function longestSpawnPlan(
  planFor: (chain: null | string) => SpawnPlan,
): SpawnPlan {
  let longest = planFor(null);
  for (let length = 1; length <= SESSION_NAME_LIMIT; length += 1) {
    const plan = planFor('X'.repeat(length));
    if (typedCommandBytes(plan.command) > typedCommandBytes(longest.command)) {
      longest = plan;
    }
  }
  return longest;
}

/**
 * Write the kickoff file: null when written, else why not. `wx`: an existing
 * file is never overwritten, since each one is a record.
 */
export function writeKickoffFile(path: string, kickoff: string): string | null {
  try {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, kickoff, {encoding: 'utf8', flag: 'wx'});
    return null;
  } catch (error) {
    return String(error);
  }
}

/**
 * home-base-v8z8d.3: every spawned session starts in auto mode, whatever the
 * repo's own settings say, the same as a handoff's successor. Justin,
 * 2026-11-11: "Yes, always in Auto." A spawned session that stopped on a
 * permission prompt sat waiting with nobody watching. There is deliberately no
 * knob for it; the accepted cost is that it overrides a stricter mode a repo's
 * local settings chose.
 */
export const SPAWN_PERMISSION_MODE: HandoffPermissionMode = 'auto';

/**
 * The text `new-workspace --command` types into the new pane's zsh.
 *
 * D8 (home-base-ys9t7.5.4 item 3): environment assignments come first, so
 * claude and its hooks carry them. SPAWNED_BY_SESSION_ENV names the session
 * that ran `thread spawn` (the child's capture links the two beads);
 * SPAWN_KICKOFF_ENV says the first prompt is the kickoff, typed by spawn and
 * not by Justin (the quota drops it). Neither is written when it does not
 * apply.
 *
 * home-base-8vywn: the kickoff itself is never typed. With `kickoffFile` set,
 * claude's prompt is that file's text, read back by kickoffFileWord, so the
 * typed line stays short however long the kickoff is.
 */
export function spawnCommand(input: {
  /**
   * home-base-9fp8c.2: the chain-name reservation the new session's capture
   * claims, typed as CHAIN_NAME_RESERVATION_ENV; null when none was made.
   */
  chainNameReservation?: string | null;
  /** `--continues <bead>`: typed as JUSTIN_SDK_CONTINUES (home-base-npbse.1.2). */
  continues?: string | null;
  /** `claude --effort` (home-base-en116 D5); absent or null: not typed. */
  effort?: null | string;
  /** The file holding the first prompt; null: no kickoff. */
  kickoffFile: string | null;
  model: string | null;
  name: string;
  remoteControl: boolean;
  /**
   * home-base-eckbt D2: the new session's pre-assigned id, typed as
   * `claude --session-id <uuid>`, only when the session running `thread
   * spawn` is private (its mark is written before this is typed). null: no
   * --session-id, the command as before.
   */
  sessionId?: string | null;
  /** The session running `thread spawn`, or null outside one. */
  spawnedBySession?: string | null;
}): string {
  const assignments: string[] = [];
  if (input.continues != null) {
    assignments.push(`${CONTINUES_ENV}=${zshWord(input.continues)}`);
  }
  if (input.spawnedBySession != null) {
    assignments.push(
      `${SPAWNED_BY_SESSION_ENV}=${zshWord(input.spawnedBySession)}`,
    );
  }
  if (input.chainNameReservation != null) {
    assignments.push(
      `${CHAIN_NAME_RESERVATION_ENV}=${zshWord(input.chainNameReservation)}`,
    );
  }
  if (input.kickoffFile != null) assignments.push(`${SPAWN_KICKOFF_ENV}=1`);
  // home-base-v8z8d.3: always auto mode, first among the flags as in the
  // handoff successor's command (D7 there). No knob: Justin, 2026-11-11.
  const words = ['claude', '--permission-mode', SPAWN_PERMISSION_MODE];
  // home-base-eckbt: the shared word order with home-base-en116 is
  // --permission-mode, [--session-id], [--model], [--effort],
  // [--remote-control], --name, [prompt].
  if (input.sessionId != null) words.push('--session-id', input.sessionId);
  if (input.model != null) words.push('--model', input.model);
  if (input.effort != null) words.push('--effort', input.effort);
  if (input.remoteControl) words.push('--remote-control', input.name);
  // home-base-6n7my.2 D9: always, so the title carries the marks with or without
  // Remote Control, the same as a handoff's successor.
  words.push('--name', input.name);
  const typed = [...assignments, ...words.map(zshWord)];
  // The prompt is claude's positional argument (`claude [options] [prompt]`),
  // so it goes last, after every flag.
  if (input.kickoffFile != null) typed.push(kickoffFileWord(input.kickoffFile));
  return typed.join(' ');
}

/**
 * How to reach the session from the phone. Wording checked 2026-10-18 against
 * code.claude.com/docs/en/remote-control and /docs/en/mobile: "In the Claude
 * mobile app, tap Code in the navigation to reach the session list. Remote
 * Control sessions show a computer icon with a green status dot when online";
 * the phone is "a window into that local session, so your computer has to
 * stay on and the claude process has to keep running"; after a sleep "Claude
 * Code reconnects when the machine comes back online".
 */
export function connectLines(name: string): string[] {
  return [
    `Open the Claude app, tap Code, and pick "${name}" in the session list. A Remote Control session shows a computer icon with a green dot while it is online. claude.ai/code lists it too.`,
    'The session runs on this Mac; the phone is a window onto it. Keep the claude process in that workspace running: closing the workspace or quitting claude takes the session offline. If the Mac sleeps, it reconnects when the Mac wakes.',
  ];
}

export async function spawnSession(
  options: SpawnOptions,
  deps: Partial<SpawnDeps> = {},
): Promise<SpawnResult> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  // ---- 0. access (home-base-11ya7.9): first, so a dry run refuses too ----
  const notAllowed = spawnNotAllowed(cwd, env);
  if (notAllowed != null) return notAllowed;

  // ---- 1. refusals: nothing reaches cmux before these pass ----
  const typed = options.dir == null ? '' : options.dir.trim();
  if (typed === '') return stop(2, 'name the directory to start in');
  const name = options.name == null ? null : oneLine(options.name);
  if (name === '') return stop(2, '--name needs at least one word');
  const model = options.model == null ? null : options.model.trim();
  if (model === '') return stop(2, '--model needs a model name');
  const effort = options.effort == null ? null : options.effort.trim();
  if (effort != null && !isEffortLevel(effort)) {
    return stop(
      2,
      `--effort ${JSON.stringify(effort)} is not a level claude takes: ${EFFORT_LEVELS_TEXT}`,
    );
  }
  const kickoff = options.kickoff == null ? null : options.kickoff.trim();
  if (kickoff === '') return stop(2, '--kickoff needs the text of a prompt');
  // home-base-8vywn: no program argument can carry a NUL byte, so claude
  // would receive the kickoff cut short at the first one.
  if (kickoff?.includes('\0') === true) {
    return stop(2, '--kickoff holds a NUL byte, which claude cannot receive');
  }
  const dir = resolveSpawnDir(typed, cwd, env);
  const checked = checkDir(dir);
  if (checked.kind === 'missing') return stop(2, `${dir} does not exist`);
  if (checked.kind === 'notDirectory') {
    return stop(2, `${dir} is not a directory`);
  }
  if (checked.kind === 'unreadable') {
    return stop(2, `${dir} cannot be read: ${checked.reason}`);
  }

  // ---- home-base-5uu56.2.4: is the kickoff's work already held? Knob, default off ----
  if (
    kickoff != null &&
    options.anyway !== true &&
    resolveThreadConfig({cwd, env}).spawn.holdersGate
  ) {
    const held = await (deps.holders ?? checkKickoffHolders)({
      cwd,
      dir,
      env,
      kickoff,
    });
    const refusal = holdersRefusalLines(held);
    if (refusal != null) return {exitCode: 3, lines: refusal};
  }

  // ---- the plan: every argument, before cmux is touched ----
  const continues = options.continues ?? null;
  // One set of readers for the marks and the continued session's privacy.
  const readers =
    continues == null
      ? null
      : (deps.numberReaders ?? spawnReaders({cwd, dir, env}));
  const marks = spawnMarks({
    continues,
    cwd,
    dir,
    env,
    ...(readers != null ? {readers} : {}),
  });
  // home-base-eckbt.1 D1: the continued session is a privacy source too.
  const continued =
    continues == null || readers == null
      ? null
      : continuedSession(continues, readers);
  const {remoteControl} = options;
  // D8: the session running this, so the child links to it (item 3).
  const parent = sessionIdFrom(null, env);
  const spawnedBySession = parent.ok ? parent.id : null;
  // home-base-eckbt D1, D2: a session started by a private session is private
  // itself. Its id is chosen here and marked before the command is typed;
  // a public launcher (or none) types exactly the command it typed before.
  const privacy = childPrivacy({
    cwd,
    env,
    newSessionId: deps.newSessionId ?? randomUUID,
    sources: [
      spawnedBySession,
      continued?.kind === 'found' ? continued.sessionId : null,
    ],
    // home-base-eckbt.1 D2: a continued bead that names no session, or
    // cannot be read, makes the new session private.
    unknown:
      continued?.kind === 'unknown' && continues != null
        ? {from: continues, reason: continued.reason}
        : null,
  });
  const childSessionId =
    privacy.kind === 'private' ? privacy.childSessionId : null;
  const now = options.now ?? new Date();
  // One random part names the kickoff file and the chain-name reservation,
  // so the registry line and the kickoff can be traced to one spawn.
  const suffix = randomBytes(4).toString('hex');
  // home-base-8vywn: the kickoff goes to a file, never into the typed line.
  const kickoffPlan =
    kickoff == null
      ? null
      : {path: spawnKickoffPath(env, now, suffix), text: kickoff};
  // home-base-9fp8c.2 (D3 of home-base-9fp8c): a first session whose repo
  // names chains in its capture gets its chain name reserved just before the
  // workspace opens, so the launch name carries the mark from the first
  // second. With --continues the marks are the predecessor's, as before.
  // home-base-9fp8c.5, folded in: only where the SDK that will run the new
  // session's capture can claim the name (chain-name-claim.ts), so a repo
  // pinned to an older SDK never shows one name at launch and another in
  // the inbox. Otherwise it opens unmarked, as before, and says why.
  const claim = continues == null ? chainNameClaimVerdict(dir, env) : null;
  const reservationId =
    claim?.kind === 'can' ? `${spawnStamp(now)}-${suffix}` : null;
  const cannotClaim = (lead: string): null | string =>
    claim?.kind === 'cannot'
      ? `${lead}, so the session opens without one: ${claim.reason}`
      : null;
  const window = spawnWindow(env);
  const planFor = (chain: null | string): SpawnPlan => {
    const workspaceName = spawnWorkspaceName(
      dir,
      name,
      env,
      chain == null ? marks : {...marks, chain},
    );
    const command = spawnCommand({
      chainNameReservation: chain == null ? null : reservationId,
      continues,
      effort,
      kickoffFile: kickoffPlan?.path ?? null,
      model,
      name: workspaceName,
      remoteControl,
      sessionId: childSessionId,
      spawnedBySession,
    });
    const spawnArgs = ['new-workspace', '--name', workspaceName];
    spawnArgs.push('--cwd', dir, '--command', command, '--focus', 'false');
    spawnArgs.push(...window.args);
    return {command, spawnArgs, workspaceName};
  };
  // A command this long would arrive cut and never run, while cmux still
  // answers OK: refused here, before cmux and before any write, dry run too.
  // With a reservation to come, the longest any chain name can make (E).
  const longest =
    reservationId == null ? planFor(null) : longestSpawnPlan(planFor);
  const tooLong = typedCommandTooLong(longest.command);
  if (tooLong != null) {
    // home-base-eckbt: the --session-id of a private launch is never dropped
    // to fit; the launch is refused instead.
    const privateWords =
      childSessionId == null
        ? ''
        : ' The --session-id that keeps the new session private counts too, and is never dropped to fit.';
    return stop(
      2,
      `${tooLong}${reservationId == null ? '' : ' with the longest chain name it could reserve'}. Shorten --model or --name, or XDG_STATE_HOME (the kickoff file's directory); the kickoff's own length does not count, because it is not typed.${privateWords} Nothing was written or opened.`,
    );
  }
  const sizeValue = (plan: SpawnPlan): string => {
    const limit = `${TYPED_COMMAND_BYTE_LIMIT} or more is refused`;
    const most = typedCommandBytes(longest.command);
    if (reservationId == null) {
      return `${typedCommandBytes(plan.command)} bytes typed (${limit})`;
    }
    return options.dryRun
      ? `at most ${most} bytes typed, with the longest chain name a reservation can give (${limit})`
      : `${typedCommandBytes(plan.command)} bytes typed; at most ${most} with any chain name (${limit})`;
  };
  const planFields = (plan: SpawnPlan, chain: null | string): Field[] => {
    const list: Field[] = [
      {label: 'Workspace', value: plan.workspaceName},
      {label: 'Directory', value: dir},
      {label: 'Command', value: plan.command},
      {label: 'Command size', value: sizeValue(plan)},
      {label: 'Window', value: window.text},
    ];
    if (chain != null) list.push({label: 'Chain name', value: chain});
    // home-base-eckbt: said only when private, so a public launch's output
    // is what it was.
    if (privacy.kind === 'private') {
      list.push({
        label: 'Private',
        value: options.dryRun
          ? `${childPrivacyText(privacy)}. This dry run marked nothing; a real run picks its own id and marks it before it opens the workspace.`
          : childPrivacyText(privacy),
      });
    }
    if (kickoffPlan != null) {
      list.push({
        label: 'Kickoff file',
        value: options.dryRun
          ? `${kickoffPlan.path} (not written: dry run)`
          : kickoffPlan.path,
      });
      list.push({label: 'Kickoff', value: kickoffPlan.text});
    }
    return list;
  };
  const warning = trustWarning(checkFolderTrust(dir, env));
  const style = outputStyle();
  const indent = stepColumn(0);
  const render = (
    fields: readonly Field[],
    workspaceName: string,
    title: string,
    emoji: string,
  ): string[] => {
    const lines = [
      sectionHeader(title, {color: style.color, emoji}),
      '',
      fieldLines(fields, {...style, indent}),
    ];
    if (warning != null) {
      lines.push(
        '',
        wrapHanging(warning, {hang: indent, indent, width: style.width}),
      );
    }
    if (!remoteControl) return lines;
    const connect = {color: style.color, emoji: '📱'};
    lines.push('', sectionHeader('Connect from your phone', connect), '');
    for (const text of connectLines(workspaceName)) {
      lines.push(wrapHanging(text, {hang: indent, indent, width: style.width}));
      lines.push('');
    }
    lines.pop();
    return lines;
  };
  const socket = liveSocketPath(env);

  if (options.dryRun) {
    // E: a dry run writes nothing, so it reserves nothing; it shows where
    // the name goes.
    const shown =
      reservationId == null ? planFor(null) : planFor(CHAIN_NAME_PLACEHOLDER);
    const fields = planFields(
      shown,
      claim?.kind === 'can'
        ? `the SDK at ${claim.sdk} can claim one, so a real run reserves one in ${chainNamesPath(env)} just before it opens the workspace, and puts it where ${CHAIN_NAME_PLACEHOLDER} stands; this dry run reserved nothing`
        : cannotClaim('a real run reserves no chain name'),
    );
    const found = 'path' in socket;
    const dryEnv = found ? {CMUX_SOCKET_PATH: socket.path} : {};
    const binary = resolveCmuxBinary(env).path;
    const argv = [binary, ...cmuxArgv(dryEnv, shown.spawnArgs)];
    fields.push({
      label: 'cmux socket',
      value: found
        ? socket.path
        : `not found (${socket.reason}), so a real run would refuse`,
    });
    fields.push({label: 'cmux argv', value: JSON.stringify(argv)});
    return {
      exitCode: 0,
      lines: render(
        fields,
        shown.workspaceName,
        'Dry run: nothing opened',
        '🔎',
      ),
    };
  }

  // ---- 1b. the handoff gate, knob on only (home-base-mbnjv.2, C4) ----
  const gated = await (deps.gate ?? spawnGate)({cwd, env});
  if (gated.kind === 'stop') {
    return {exitCode: gated.exitCode, lines: gated.lines};
  }
  // home-base-kj353: an unknown usage reading the gate let through is named
  // on every outcome from here on, not only on "Opened".
  const usageValue =
    gated.usageUnknown == null
      ? null
      : spawnUsageUnknownValue(gated.usageUnknown);
  const withUsage = (result: SpawnResult): SpawnResult =>
    usageValue == null
      ? result
      : {...result, lines: [...result.lines, '', `Usage: ${usageValue}`]};

  // ---- 2. cmux: the socket, then a ping (respawn.ts rules) ----
  if ('reason' in socket) {
    return withUsage(
      stop(
        2,
        `cmux cannot be found: no CMUX_SOCKET_PATH, and ${socket.reason}`,
      ),
    );
  }
  const cmuxEnv = {...env, CMUX_QUIET: '1', CMUX_SOCKET_PATH: socket.path};
  const run = deps.run ?? realCmuxRunner(undefined, cmuxEnv);
  const ping = await run(['ping']);
  if (ping.kind === 'failed') {
    const allow = socketSettingsJson(socket.path).trim();
    const hint = `If this session is sandboxed, the sandbox blocks the cmux socket: add ${allow} to your Claude Code user settings, or retry with the sandbox disabled.`;
    return withUsage(
      stop(2, `cmux cannot be reached: ${ping.reason}\n${hint}`),
    );
  }

  // ---- 2a. home-base-eckbt D2: the new session's private mark, after the
  // ping (as the kickoff file, below) and before anything is typed. FAIL
  // CLOSED: a mark that cannot be written starts nothing. ----
  if (privacy.kind === 'private') {
    const marked = markChildPrivate(privacy, env, now);
    if (marked.kind === 'failed') {
      return withUsage(
        stop(
          2,
          `the session running this (${privacy.parentSessionId}) is private, so the new session must be marked private before it starts, and its mark ${marked.path} could not be written: ${marked.error}. Nothing was opened.`,
        ),
      );
    }
  }

  // ---- 2b. the kickoff file (home-base-8vywn): only now, after the ping,
  // so a sandboxed first try still fails on the ping (see the header) ----
  if (kickoffPlan != null) {
    const failed = writeKickoffFile(kickoffPlan.path, kickoffPlan.text);
    if (failed != null) {
      return withUsage(
        stop(
          2,
          `the kickoff file ${kickoffPlan.path} could not be written, so the session would start without its kickoff: ${failed}. Nothing was opened.`,
        ),
      );
    }
  }

  // ---- 2c. the chain name (home-base-9fp8c.2): reserved only now, after the
  // gate, the ping and the kickoff file, so a refusal burns no name. A
  // registry that cannot be read, locked or appended to opens the session
  // without a mark, and says why (D). ----
  let plan = planFor(null);
  let chainValue = cannotClaim('no chain name was reserved');
  if (reservationId != null) {
    const reserved = reserveChainName({env, id: reservationId, now});
    if (reserved.kind === 'reserved') {
      const text = chainNameText(reserved.name);
      plan = planFor(text);
      chainValue = `${text}, reserved in ${chainNamesPath(env)} as ${reservationId}: the new session's capture gives it to its session bead`;
    } else {
      chainValue = `no chain name was reserved, so the session opens without one: ${reserved.reason}`;
    }
  }
  const {spawnArgs, workspaceName} = plan;
  // By construction no longer than `longest`; checked so a bug here can
  // never type a command that is cut.
  const cut = typedCommandTooLong(plan.command);
  if (cut != null) {
    return withUsage(stop(2, `${cut}. Nothing was opened.`));
  }
  const fields = planFields(plan, chainValue);
  if (usageValue != null) fields.push({label: 'Usage', value: usageValue});

  // ---- 3. the workspace ----
  const made = await run(spawnArgs);
  const stdout = made.kind === 'ok' ? made.stdout.trim() : '';
  const ref = /^OK\s+(\S+)/u.exec(stdout)?.[1] ?? null;
  if (ref == null) {
    const cmux =
      made.kind === 'failed'
        ? made.reason
        : `cmux printed ${JSON.stringify(stdout)}`;
    return withUsage(stop(1, `cmux did not confirm a new workspace: ${cmux}`));
  }
  fields.splice(1, 0, {label: 'Workspace id', value: ref});
  // home-base-ys9t7.9.1 B3: the name is the tool's, so the new session's
  // first naming sync replaces it instead of keeping it as Justin's. It waits
  // up to 5 s for cmux to list the new ref (home-base-9fp8c.7), on the same
  // injected sleep as the screen check.
  const recorded = await recordNewWorkspace({
    beadId: null,
    env,
    name: workspaceName,
    payload: ref,
    repo: basename(primaryCheckoutOf(dir)),
    run,
    sessionId: null,
    setBy: 'spawn',
    sleep: deps.sleep,
  });
  fields.push({
    label: 'Name record',
    value: describeNewWorkspaceRecord(recorded),
  });

  // ---- 4. the screen check (home-base-edf4y D1, D2): "Opened" only once
  // claude's input box is seen. After the name record, so a failure can name
  // the workspace. The uuid when the record found it, else cmux's ref. ----
  const workspaceId =
    recorded.kind === 'recorded' ? recorded.workspaceId : null;
  const {screen, tab} = await readNewTab({
    clock: deps.clock ?? Date.now,
    pollMs: deps.screenPollMs ?? SUCCESSOR_POLL_MS,
    run,
    sleep:
      deps.sleep ??
      ((ms) =>
        new Promise((done) => {
          setTimeout(done, ms);
        })),
    timeoutMs: deps.screenTimeoutMs ?? SUCCESSOR_TIMEOUT_MS,
    workspace: workspaceId ?? ref,
  });
  if (screen.kind !== 'started') {
    return withUsage(
      notConfirmed({name: workspaceName, ref, screen, workspaceId}),
    );
  }
  fields.push({
    label: 'Claude',
    value: `running: its input box was seen in the new tab (${tab ?? 'unknown tab'})`,
  });
  return {
    exitCode: 0,
    lines: render(fields, workspaceName, 'Opened a new session', '🌱'),
  };
}

export async function runThreadSpawn(options: SpawnOptions) {
  const {exitCode, lines} = await spawnSession(options);
  const write = exitCode === 0 ? console.log : console.error;
  for (const line of lines) write(line);
  return exitCode;
}
