/**
 * `thread handoff` with componentConfig.thread.handoff.successor on: hand the
 * session off and start its successor in a new tab of the caller's cmux
 * workspace, or refuse and say why (epic home-base-mbnjv D1, D2, D5, D7, D10
 * and C2-C5; built by home-base-mbnjv.2). It absorbs the launch half of the
 * retired `thread respawn` (C3); respawn.ts keeps the shared helpers.
 *
 * With the knob OFF, `threadHandoffCommand` runs today's handOff() and prints
 * describeHandoffOutcome(), byte for byte (D10). `--to` keeps today's
 * link-only behaviour with the knob on too: the successor already exists.
 *
 * ORDER with the knob on. Nothing is written before step 3.
 *   1. Refusals, exit 2: --session naming another session (the tab and the
 *      environment belong to the caller), no session bead, a checkout that is
 *      gone, an empty --model, an --effort that is not a level claude
 *      takes (home-base-en116), a claude line of TYPED_COMMAND_BYTE_LIMIT
 *      bytes or more (home-base-8vywn: a typed line is cut at 1,024 bytes).
 *   2. The gate (handoff-gate.ts). Refused: handOff() as today, the block
 *      file, the refusal recorded on the session bead, the block and the
 *      final-refusal message printed, exit 3, nothing opened (C2).
 *      Deferred (cmux still silent at the deadline, home-base-89c8h.1): the
 *      same writes under the handoff-deferred label, exit 4, run it again.
 *   3. The caller's pane, read-only (readPaneOfSurface): not found is exit 2,
 *      a timeout at the deadline defers.
 *   4. handOff(), then the block file <threads state dir>/handoffs/<sid>.md.
 *   THE BLOCK FILE is written for EVERY handoff that was recorded, whatever
 *   the exit (0, 1, 3, 4), right after handOff() and before anything is
 *   printed (home-base-dfilh.5 H1). Claude Code cuts the middle out of a
 *   failed command's output past about 10,000 characters (measured on
 *   2.1.334, the bead's notes), so on every exit but 0 the printed block can
 *   reach the session cut; the file is how it reaches Justin whole, and the
 *   summary names it. A write that fails is said, never silent.
 *   5. `cmux new-surface --workspace <caller's> --pane <caller's> ...
 *      --command <zsh-quoted claude line> --focus false` (C5). The command is
 *      TYPED into an interactive zsh (measured by the conductor 2026-10-29),
 *      so every word goes through zshWord.
 *   6. The screen check (D7): `cmux read-screen` of the new tab for up to
 *      SUCCESSOR_TIMEOUT_MS. A dialog is reported (exit 1), never answered:
 *      this module sends no key and types nothing. Claude Code's input box
 *      with no dialog is "started" (exit 0). Neither is exit 1 (rule 7: an
 *      unseen start is not a start).
 *   7. (mbnjv.3) The caller's own tab is titled "↪ H2 handed off to H3: …"
 *      (home-base-9ihcl.10, tab-title.ts).
 *   Exit 0, 3 and 4 after a recorded handoff end with the short handoff
 *   summary (home-base-9ihcl.6, handoff-summary.ts): what the session pastes
 *   as its final message in place of the status block.
 *   8. (mbnjv.4) predecessor exit or close: a detached watcher is started
 *      that acts on the caller's own tab only after the handshake
 *      (handoff-predecessor.ts). keep starts nothing.
 *
 * PRIVACY (home-base-eckbt D1 to D3). When the session handing off (or the
 * one running the command) is private, the next session is private too: its
 * id is chosen before anything is written, marked private right after the
 * dry-run and sandbox checks (a mark that cannot be written is exit 2 with
 * nothing written), typed as `--session-id <uuid>` in the new tab, and named
 * in the block and the summary as `claude --session-id <uuid>` for a session
 * Justin starts by hand (switch off, exit 1, 3 or 4). A public session's
 * handoff is exactly what it was.
 *
 * POST-LAUNCH HOOK POINT (mbnjv.3 tab names, mbnjv.4 the predecessor
 * watcher): `launchSuccessor` returns a SuccessorLaunch with both tabs' ids;
 * a later step belongs in handoffWithSuccessor right after the screen check
 * says `started`, before the exit-0 lines are built.
 */

import type {Field, OutputStyle} from '../cli-style';
import type {CmuxRunner} from './cmux';
import type {ResolvedThreadConfig} from './config';
import type {ChainReaders} from './handoff-chain';
import type {CompactionHandoffDeps} from './handoff-compaction';
import type {
  CompactionGateResult,
  HandoffDeferralReason,
  HandoffGateReaders,
  HandoffGateResult,
  RecordRefusalOutcome,
} from './handoff-gate';
import type {ResolvedHandoffConfig} from './handoff-knob';
import type {HandoffNumber} from './handoff-number';
import type {HandoffBlockFile, HandoffSummaryTab} from './handoff-summary';
import type {EnvLike} from './paths';
import type {
  HandoffBlockStatus,
  HandoffRequestCount,
  PrivateStart,
  SuccessorActivityReader,
} from './session-handoff';
import type {FoundSession} from './session-select';

import {randomUUID} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

import {saysBeadsLocked} from '../beads/br';
import {fieldLines, outputStyle, sectionHeader, stepColumn} from '../cli-style';
import {SDK_BIN_BY_PATH, SDK_HANDOFF_CALL} from '../sdk-invocation';
import {chainNamesKnob} from './chain-names';
import {
  cmuxArgv,
  gateCmuxRunner,
  readPaneOfSurface,
  readSurfaceIdOfRef,
  renameTab,
  resolveCmuxBinary,
} from './cmux';
import {compactionsSinceJustinTyped} from './compaction-unattended';
import {resolveRepoTag} from './config';
import {focusRootOfCheckout} from './focus-command';
import {
  HANDOFF_GATE_DEADLINE_MS,
  handoffDeferralMessage,
  realChainLevelReaders,
  realHandoffGateReaders,
  recordDeferral,
  recordLaunch,
  recordRefusal,
  runCompactionGate,
  runHandoffGate,
} from './handoff-gate';
import {
  handoffNumberOf,
  mayorSuccessorSentence,
  successorMarks,
} from './handoff-number';
import {
  appendPredecessorLog,
  appendSessionNote,
  focusCommandOf,
  liveCmuxRunner,
  PREDECESSOR_POLL_MS,
  PREDECESSOR_SETTLE_MS,
  PREDECESSOR_TIMEOUT_MS,
  predecessorLogPath,
  type PredecessorWatch,
  startPredecessorWatch,
  tombstoneLines,
  type WatcherStart,
  watcherStartedNote,
} from './handoff-predecessor';
import {handoffSummary} from './handoff-summary';
import {dialogOnScreen, findInputBox, screenLines} from './pane-join';
import {threadsStateDir} from './paths';
import {
  childPrivacy,
  childPrivacyText,
  markChildPrivate,
  type PrivateChild,
  privateStartCommand,
} from './privacy';
import {
  kickoffFileWord,
  kickoffText,
  liveSocketPath,
  typedCommandTooLong,
  zshWord,
} from './respawn';
import {CONTINUES_ENV, MAYOR_ROLE_LABEL} from './session-bead';
import {
  checkNamedSuccessors,
  describeHandoffOutcome,
  earlierSuccessorsLine,
  handOff,
  realHandoffNumberReaders,
  realSuccessorActivity,
  restatedBlock,
} from './session-handoff';
import {
  SESSION_NAME_LIMIT,
  type SessionMarksOptions,
  sessionName,
} from './session-name';
import {selectSession, sessionBeadsKnob} from './session-select';
import {handedOffTabTitle} from './tab-title';
import {
  EFFORT_LEVELS_TEXT,
  type InheritedEffort,
  inheritedEffort,
  isEffortLevel,
  readSessionModel,
  type SessionModelRead,
} from './transcript-model';
import {sessionRepoOf} from './workspace-name-session';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** How often the new tab's screen is read while Claude Code starts. */
export const SUCCESSOR_POLL_MS = 500;

/** How long the successor gets to show its input box (D7: about 20 s). */
export const SUCCESSOR_TIMEOUT_MS = 20_000;

/** A tab or session name is cut to this many characters (as respawn did). */
export const SUCCESSOR_NAME_LIMIT = SESSION_NAME_LIMIT;

/** The most screen lines a failure quotes. */
const QUOTED_SCREEN_LINES = 40;

/** What exit 0 tells the caller (the 1r6d.31 failure: it kept working). */
export const SUCCESSOR_STARTED_NEXT =
  'Next: end your turn now. Your final message is the handoff summary below, as printed, in place of the status block, and nothing else. Do not keep working: your successor is already working in the same checkout. If a subagent or a background shell of yours is still running, add one line under the summary saying so: when this tab exits or closes, they end with it (hand off only with no background work running).';

/**
 * What exit 3 tells the caller about its final message (home-base-9ihcl.6,
 * home-base-dfilh.5 H2, home-base-dfilh.6 R1): nothing opened, so this
 * session is still the live one, and the block goes to Justin as its file.
 */
export const HANDOFF_REFUSED_SUMMARY_NEXT =
  'No new session started: this session is still the live one. Your final message is the summary below, as printed, in place of the status block. Never paste the handoff block from this output: Claude Code cuts the middle out of a failed command’s long output. Send the block file the summary names with SendUserFile (load it with ToolSearch if it is not in your tools), then stop. Do not run thread handoff again.';

/** The same for exit 4: only once the command has still exited 4 at its last try. */
export const HANDOFF_DEFERRED_SUMMARY_NEXT =
  'No new session started: this session is still the live one. Run the same command again at once, up to 3 more times. If this was your last try and it still exits 4, your final message is the summary below, as printed, in place of the status block, and you send the block file it names with SendUserFile. Never paste the handoff block from this output: Claude Code cuts the middle out of a failed command’s long output.';

/**
 * What exit 2 tells the caller when its call ran inside the Claude Code
 * sandbox (home-base-mbnjv.9 design 3 and 4, fix-round F9): fix the call and
 * run it once more; a second exit 2 is reported, never worked around.
 */
export const SANDBOXED_CALL_INSTRUCTIONS = [
  `Run it once more, bare, from the repository root: \`${SDK_HANDOFF_CALL} --note "<one line>"\`, with nothing before or after it (no \`cd … &&\`, no redirect, no \`$(…)\`) and no backtick in the note. It must start with \`${SDK_BIN_BY_PATH}\`: Claude Code never excludes a call that starts with bun from the sandbox. If \`${SDK_BIN_BY_PATH}\` is not in the current directory, run \`cd <repository root>\` as its own Bash call first.`,
  'Do not set dangerouslyDisableSandbox, and never start a session another way: no cmux command, no claude command.',
  'If exit 2 comes back again, put this output in your final report and stop: Justin’s global sandbox exclusion for thread handoff may be missing (`bun run justin-sdk doctor` names it under HANDOFF_SANDBOX).',
] as const;

/** What every exit 1 after the handoff tells the caller. */
export const HANDOFF_STEP_FAILED_INSTRUCTIONS = [
  'Finish your final report: quote this output for Justin and stop. Where it names a saved block file, send that file with SendUserFile rather than pasting the block: Claude Code cuts the middle out of a failed command’s long output.',
  'Do not run thread handoff again: this session is already handed off.',
  'Never start a session another way: no cmux command, no claude command.',
] as const;

/**
 * Save the handoff block to its file (home-base-dfilh.5 H1). An empty block
 * is a failure to save, never a saved empty file (rule 7).
 */
export function saveHandoffBlock(
  path: string,
  block: string,
): HandoffBlockFile {
  if (block === '') {
    return {kind: 'failed', path, reason: 'the handoff printed no block'};
  }
  try {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, `${block}\n`);
    return {kind: 'saved', path};
  } catch (error) {
    return {kind: 'failed', path, reason: String(error)};
  }
}

/** The line that names the block file in an output with no summary (exit 1). */
export function blockFileLine(blockFile: HandoffBlockFile): string {
  return blockFile.kind === 'saved'
    ? `The handoff block is saved in ${blockFile.path}.`
    : `⚠️ The handoff block could NOT be saved to ${blockFile.path}: ${blockFile.reason}`;
}

// ---------------------------------------------------------------------------
// Pure parts: the name, the claude line, the cmux argv, the parse
// ---------------------------------------------------------------------------

/** The session's repo TAG, resolved as successorName (below) says. */
export function sessionRepoTag(
  session: FoundSession,
  env: EnvLike,
): null | string {
  const repo = sessionRepoOf({
    beadsDir: session.beadsDir,
    checkoutPath: session.checkoutPath,
    sightings: session.sightings,
  });
  return resolveRepoTag({checkout: session.checkoutPath, env, repo});
}

/** This session's own number (home-base-6n7my.2 D3). */
export function ownHandoffNumber(
  session: FoundSession,
  readers: ChainReaders,
): HandoffNumber {
  const {id, labels} = session.bead;
  return handoffNumberOf({id, labels}, readers);
}

/**
 * successorName from a number already read, so the successor's name, the old
 * tab's title and the handoff summary all show the same chain
 * (home-base-9ihcl.10).
 */
export function successorNameOf(
  session: FoundSession,
  repoTag: null | string,
  numbers: {own: HandoffNumber},
  options: SessionMarksOptions = {},
): string {
  return sessionName(
    repoTag,
    session.bead.title,
    successorMarks(session.bead.labels, numbers.own, options),
  );
}

/** The old tab's title once it handed off (tab-title.ts, home-base-9ihcl.10). */
export function oldTabTitleOf(
  session: FoundSession,
  repoTag: null | string,
  numbers: {own: HandoffNumber},
  options: SessionMarksOptions = {},
): string {
  const marks = successorMarks(session.bead.labels, numbers.own, options);
  return handedOffTabTitle({
    chain: marks.chain ?? null,
    mayor: marks.mayor,
    own: numbers.own,
    repoTag,
    title: session.bead.title,
  });
}

/**
 * "[MAYOR][TAG][#<n>] <session title>", cut to SUCCESSOR_NAME_LIMIT characters
 * (home-base-mbnjv.3 item 6): the repo TAG resolved the way workspace naming
 * and the inbox resolve it (sessionRepoOf, then resolveRepoTag from the
 * session's own checkout), so the successor's --name, --remote-control name,
 * its tab title and the workspace name all start with the same tag.
 * home-base-6n7my.2 D9: n is this session's own number plus 1, `[#?]` when its
 * own number is unknown, and [MAYOR] only when this session has the label.
 */
export function successorName(
  session: FoundSession,
  env: EnvLike,
  readers: ChainReaders = realHandoffNumberReaders({
    env,
    fallbackDbs: [session.db],
  }),
): string {
  return successorNameOf(session, sessionRepoTag(session, env), {
    own: ownHandoffNumber(session, readers),
  });
}

/**
 * D7: `claude --permission-mode <m> --remote-control <name> --name <name>
 * [--model <m>] [--effort <level>] <kickoff>`. The kickoff is claude's
 * positional prompt, so it goes last; it is prose and never starts with "/"
 * (kickoffText). These are the words claude receives; successorCommand types
 * the kickoff as a read of its file (home-base-en116).
 */
export function successorClaudeWords(input: {
  /**
   * home-base-npbse.1.2: the predecessor's bead, typed as JUSTIN_SDK_CONTINUES
   * before `claude`; null with componentConfig.thread.handoff.autoPickup off.
   */
  continues?: string | null;
  /** home-base-en116 D5: `claude --effort`; null: claude's own default. */
  effort?: string | null;
  kickoff: string;
  model: string | null;
  name: string;
  permissionMode: string;
  /**
   * home-base-eckbt D2: the successor's pre-assigned id, typed as
   * `--session-id <uuid>`, only when the session handing off is private (the
   * id's mark is written before the tab opens). null: the words as before.
   */
  sessionId?: string | null;
}): string[] {
  const words = [
    ...(input.continues != null ? [`${CONTINUES_ENV}=${input.continues}`] : []),
    'claude',
    '--permission-mode',
    input.permissionMode,
  ];
  words.push('--remote-control', input.name, '--name', input.name);
  // home-base-eckbt: the shared word order with home-base-en116 is --name,
  // [--session-id], [--model], [--effort], <kickoff>.
  if (input.sessionId != null) words.push('--session-id', input.sessionId);
  if (input.model != null) words.push('--model', input.model);
  if (input.effort != null) words.push('--effort', input.effort);
  words.push(input.kickoff);
  return words;
}

/**
 * The text new-surface types into the new tab's zsh: every word quoted. With
 * `kickoffFile`, the last word (the kickoff) is typed as a read of that file
 * (spawn's kickoffFileWord, home-base-8vywn), so the typed line stays short
 * however long the name, the model and the kickoff are (home-base-en116, the
 * byte budget in its design field). claude receives the same words.
 */
export function successorCommand(
  words: readonly string[],
  options: {kickoffFile?: null | string} = {},
): string {
  const file = options.kickoffFile ?? null;
  if (file == null) return words.map(zshWord).join(' ');
  return [...words.slice(0, -1).map(zshWord), kickoffFileWord(file)].join(' ');
}

/** home-base-en116: the successor's kickoff, beside the block file. */
export function handoffKickoffPath(env: EnvLike, sessionId: string): string {
  return join(threadsStateDir(env), 'handoffs', `${sessionId}.kickoff.md`);
}

/** Write the kickoff file: null when written, else why not. */
export function writeHandoffKickoff(
  path: string,
  kickoff: string,
): null | string {
  try {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, kickoff, 'utf8');
    return null;
  } catch (error) {
    return String(error);
  }
}

/** What the successor is started on, and the line that says so (D1 to D5). */
export interface SuccessorLaunchSetting {
  /** The output's line. */
  line: string;
  /** What is typed after the flag; null: the flag is not typed. */
  value: null | string;
}

/**
 * home-base-en116 D1 to D3: an explicit --model wins; otherwise the model of
 * the session that runs the handoff, read from its own transcript; otherwise
 * none, and the line says why (never a guessed name).
 */
export function successorModelSetting(
  asked: null | string,
  read: () => SessionModelRead,
): SuccessorLaunchSetting {
  if (asked != null) return {line: `${asked}, as --model asked`, value: asked};
  const model = read();
  if (model.kind === 'read') {
    return {
      line: `${model.model}, this session's own model (its newest reply${model.at == null ? '' : `, ${model.at}`})`,
      value: model.model,
    };
  }
  return {
    line: `⚠️ none passed: this session's model could not be read (${model.reason}), so the successor starts on claude's own default model`,
    value: null,
  };
}

/** home-base-en116 D5: the same for --effort. */
export function successorEffortSetting(
  asked: null | string,
  inherited: () => InheritedEffort,
): SuccessorLaunchSetting {
  if (asked != null) return {line: `${asked}, as --effort asked`, value: asked};
  const effort = inherited();
  if (effort.kind === 'read') {
    return {
      line: `${effort.effort}, this session's own effort (from ${effort.source})`,
      value: effort.effort,
    };
  }
  return {
    line: `⚠️ none passed: this session's effort could not be read (${effort.reason}), so the successor starts on claude's own default effort`,
    value: null,
  };
}

/** C5: the new-surface arguments after the binary and --socket. */
export function newSurfaceArgs(input: {
  checkoutPath: string;
  command: string;
  paneId: string;
  workspaceId: string;
}): string[] {
  return [
    'new-surface',
    '--workspace',
    input.workspaceId,
    '--pane',
    input.paneId,
    '--working-directory',
    input.checkoutPath,
    '--command',
    input.command,
    '--focus',
    'false',
  ];
}

/** The new tab's refs, from "OK surface:306 pane:285 workspace:191". */
export interface NewSurfaceRefs {
  paneRef: string | null;
  surfaceRef: string;
  workspaceRef: string | null;
}

/**
 * Parse new-surface's answer (measured by the conductor 2026-10-29: "OK
 * surface:306 pane:285 workspace:191"). Without an OK and a surface ref the
 * tab is not proven to exist: null.
 */
export function parseNewSurface(stdout: string): NewSurfaceRefs | null {
  const line = stdout.trim().split('\n')[0] ?? '';
  if (!/^OK\s/u.test(line)) return null;
  const ref = (kind: string) =>
    new RegExp(`(?:^|\\s)(${kind}:\\S+)`, 'u').exec(line)?.[1] ?? null;
  const surfaceRef = ref('surface');
  if (surfaceRef == null) return null;
  return {paneRef: ref('pane'), surfaceRef, workspaceRef: ref('workspace')};
}

// ---------------------------------------------------------------------------
// The screen check (D7)
// ---------------------------------------------------------------------------

export type SuccessorScreenVerdict =
  | {kind: 'dialog'; label: string}
  | {kind: 'notYet'; why: string}
  | {kind: 'started'};

/**
 * One screen of the new tab. A dialog anywhere in its live region wins (a
 * trust or permission dialog replaces the input box). Claude Code's input
 * box, empty or showing its own suggestion, is "started". A box still holding
 * typed text is not: the kickoff may be sitting there unsent.
 */
export function classifySuccessorScreen(text: string): SuccessorScreenVerdict {
  const lines = screenLines(text);
  const dialog = dialogOnScreen(lines);
  if (dialog != null) return {kind: 'dialog', label: dialog};
  const box = findInputBox(lines);
  if (box == null) {
    return {kind: 'notYet', why: 'no Claude Code input box on the screen'};
  }
  if (box.draft !== '' && !box.suggested) {
    return {
      kind: 'notYet',
      why: 'the input box still holds text, so the kickoff may not have been submitted',
    };
  }
  return {kind: 'started'};
}

export type SuccessorScreen =
  | {kind: 'dialog'; label: string; text: string}
  | {kind: 'started'; text: string}
  | {
      kind: 'timedOut';
      /** The last screen read, or why the last read failed. */
      last: {kind: 'read'; text: string} | {kind: 'unreadable'; reason: string};
      waitedMs: number;
      why: string;
    };

/** Read the new tab until it shows a verdict or the time is up. Read-only. */
export async function waitForSuccessor(input: {
  clock: () => number;
  pollMs: number;
  run: CmuxRunner;
  sleep: (ms: number) => Promise<void>;
  surfaceRef: string;
  timeoutMs: number;
  workspaceId: string;
}): Promise<SuccessorScreen> {
  const started = input.clock();
  const args = ['read-screen', '--workspace', input.workspaceId];
  args.push('--surface', input.surfaceRef);
  for (;;) {
    const call = await input.run(args);
    let why: string;
    let last: Extract<SuccessorScreen, {kind: 'timedOut'}>['last'];
    if (call.kind === 'ok') {
      const verdict = classifySuccessorScreen(call.stdout);
      if (verdict.kind === 'dialog') {
        return {kind: 'dialog', label: verdict.label, text: call.stdout};
      }
      if (verdict.kind === 'started') {
        return {kind: 'started', text: call.stdout};
      }
      why = verdict.why;
      last = {kind: 'read', text: call.stdout};
    } else {
      why = `the screen could not be read: ${call.reason}`;
      last = {kind: 'unreadable', reason: call.reason};
    }
    const waitedMs = input.clock() - started;
    if (waitedMs >= input.timeoutMs) {
      return {kind: 'timedOut', last, waitedMs, why};
    }
    await input.sleep(input.pollMs);
  }
}

/** A screen's lines, trailing blanks dropped, the last QUOTED_SCREEN_LINES, quoted. */
export function quoteScreen(text: string): string[] {
  const lines = screenLines(text);
  let end = lines.length;
  while (end > 0 && (lines[end - 1] ?? '') === '') end -= 1;
  const shown = lines.slice(Math.max(0, end - QUOTED_SCREEN_LINES), end);
  return shown.map((line) => `  │ ${line}`);
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

export interface ThreadHandoffCommandOptions {
  cwd?: string;
  /** --dry-run: knob on only. */
  dryRun: boolean;
  /**
   * --effort for the successor: knob on only. Absent or null: this session's
   * own effort, or none when it cannot be read (home-base-en116 D5).
   */
  effort?: null | string;
  env?: EnvLike;
  /**
   * --model for the successor: knob on only. Null: this session's own model,
   * or none when it cannot be read (home-base-en116 D1, D2).
   */
  model: string | null;
  note: string | null;
  now?: Date;
  /** --session, else CLAUDE_CODE_SESSION_ID. */
  sessionId: string | null;
  style?: OutputStyle;
  /** --to: the successor already exists; link only. */
  to: string | null;
}

/** The gate as handoffWithSuccessor calls it; injected in tests. */
export type HandoffGateRunner = (input: {
  /** D4: when the gate's cmux calls must stop, shared with the pane lookup. */
  cmuxDeadlineAtMs: number;
  cwd: string;
  /** Required, so no caller can leave a real run's value to a default. */
  dryRun: boolean;
  env: EnvLike;
  limits: ResolvedHandoffConfig;
  now: Date;
  session: FoundSession;
}) => Promise<HandoffGateResult>;

export interface HandoffSuccessorDeps {
  /** The screen check's clock, in ms. */
  clock: () => number;
  gate: HandoffGateRunner;
  handOff: typeof handOff;
  /**
   * home-base-eckbt D2: the id a private session's successor gets
   * (randomUUID unless injected).
   */
  newSessionId: () => string;
  /**
   * home-base-1vcgs D2: whether a successor this session already names is
   * working now. Absent: realSuccessorActivity.
   */
  readSuccessorActivity?: SuccessorActivityReader;
  /** home-base-89c8h.1 D6: the handoff-deferred label and note. */
  recordDeferral: typeof recordDeferral;
  /** F11: the launch record on the caller's bead, before new-surface. */
  recordLaunch: typeof recordLaunch;
  recordRefusal: typeof recordRefusal;
  /** Every cmux call: the pane lookup, new-surface, read-screen. */
  run: CmuxRunner;
  sleep: (ms: number) => Promise<void>;
  /**
   * mbnjv.4: start the detached watcher that exits or closes the caller's
   * tab after the handshake. Never called when the mode is keep.
   */
  startWatcher: (watch: PredecessorWatch, env: EnvLike) => WatcherStart;
  /** The screen check's limits (tests shorten them). */
  successorPollMs: number;
  successorTimeoutMs: number;
}

/** What a started successor is: both tabs, for the post-launch steps. */
export interface SuccessorLaunch {
  blockPath: string;
  /** The tab that ran thread handoff: CMUX_SURFACE_ID and its pane. */
  caller: {paneId: string; surfaceId: string; workspaceId: string};
  name: string;
  /** The new tab, as new-surface named it. */
  successor: NewSurfaceRefs;
}

/** 0 started · 1 a step failed after the handoff · 2 nothing written · 3 refused by the gate · 4 deferred: cmux too slow to decide, run it again. */
export interface ThreadHandoffResult {
  exitCode: 0 | 1 | 2 | 3 | 4;
  /** Set when a successor tab was opened (exit 0, or exit 1 after the screen check). */
  launch: SuccessorLaunch | null;
  lines: string[];
}

function refuse(text: string): ThreadHandoffResult {
  return {
    exitCode: 2,
    launch: null,
    lines: [`thread handoff: refused: ${text}`],
  };
}

/** The real gate: runHandoffGate with the knob's limits and the real readers. */
export const realHandoffGate: HandoffGateRunner = (input) =>
  runHandoffGate({
    dryRun: input.dryRun,
    env: input.env,
    limits: input.limits,
    now: input.now,
    readers: realHandoffGateReaders({
      cmuxDeadlineAtMs: input.cmuxDeadlineAtMs,
      // F14: the CLI's own words, the half of the guard pass it must match.
      commandWords: process.argv.slice(2),
      cwd: input.cwd,
      env: input.env,
      fallbackDbs: [input.session.db],
      sessionBeadId: input.session.bead.id,
      sessionCheckoutPath: input.session.checkoutPath,
      sessionDb: input.session.db,
    }),
  });

function realDeps(env: EnvLike): HandoffSuccessorDeps {
  return {
    clock: () => Date.now(),
    gate: realHandoffGate,
    handOff,
    newSessionId: randomUUID,
    recordDeferral,
    recordLaunch,
    recordRefusal,
    run: liveCmuxRunner(env),
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    startWatcher: startPredecessorWatch,
    successorPollMs: SUCCESSOR_POLL_MS,
    successorTimeoutMs: SUCCESSOR_TIMEOUT_MS,
  };
}

/** What happens to the caller's tab, in words (mbnjv.4: exit or close). */
function oldTabPlanWords(mode: 'close' | 'exit'): string {
  const what =
    mode === 'exit'
      ? 'Claude Code here exits and the tab shows a tombstone'
      : 'this tab closes';
  return `${what} once the successor has linked and this session has stopped with nobody typing since; a detached watcher checks, and after ${Math.round(PREDECESSOR_TIMEOUT_MS / 60_000)} min it gives up and keeps the tab`;
}

/** The cmux argv as it would run, for the dry run and the failure messages. */
function fullCmuxArgv(env: EnvLike, args: readonly string[]): string[] {
  const socket = liveSocketPath(env);
  const cmuxEnv = 'path' in socket ? {CMUX_SOCKET_PATH: socket.path} : {};
  return [resolveCmuxBinary(env).path, ...cmuxArgv(cmuxEnv, args)];
}

/**
 * Exit 4 for a locked beads database (home-base-p05kz.5.1): a lock passes, so
 * it never ends a handoff the way exit 1 or 2 would. A write that met the lock
 * did not happen, and the next run repeats any write before it.
 */
function beadsLockedDeferral(
  detail: string,
  before: readonly string[] = [],
): ThreadHandoffResult {
  return {
    exitCode: 4,
    launch: null,
    lines: [
      ...before,
      ...(before.length > 0 ? [''] : []),
      handoffDeferralMessage('beadsLocked', detail),
    ],
  };
}

/** home-base-eckbt D3: what the block and the summary say for a private plan. */
function privateStartOf(plan: PrivateChild): PrivateStart {
  return {
    command: privateStartCommand(plan),
    parentSessionId: plan.parentSessionId,
  };
}

/**
 * home-base-eckbt D2: write the next session's private mark, before the
 * handoff is recorded and before anything starts. FAIL CLOSED: null when
 * written, else the exit-2 refusal, with nothing written.
 */
function markSuccessorOrRefuse(
  plan: PrivateChild,
  env: EnvLike,
  now: Date,
): null | ThreadHandoffResult {
  const marked = markChildPrivate(plan, env, now);
  if (marked.kind !== 'failed') return null;
  return refuse(
    `session ${plan.parentSessionId} is private, so the next session must be marked private before it starts, and its mark ${marked.path} could not be written: ${marked.error}. Nothing was written and no session was started.`,
  );
}

/**
 * The knob-on path. Exported for tests and for the post-launch steps of
 * mbnjv.3 and mbnjv.4; the CLI reaches it through threadHandoffCommand.
 */
export async function handoffWithSuccessor(
  options: ThreadHandoffCommandOptions & {limits: ResolvedHandoffConfig},
  deps: Partial<HandoffSuccessorDeps> = {},
): Promise<ThreadHandoffResult> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const now = options.now ?? new Date();
  const d = {...realDeps(env), ...deps};
  const style = options.style ?? outputStyle();
  const indent = stepColumn(0);

  // ---- 1. refusals: nothing is written before these pass ----
  const own = env.CLAUDE_CODE_SESSION_ID ?? '';
  const asked = options.sessionId?.trim() ?? '';
  if (asked !== '' && asked !== own) {
    return refuse(
      `--session ${asked} is not the session this runs in (${own === '' ? 'CLAUDE_CODE_SESSION_ID is not set' : own}). With componentConfig.thread.handoff.successor on, the successor opens beside the caller's own tab, so thread handoff hands off only the session it runs in. Nothing was written.`,
    );
  }
  const model = options.model == null ? null : options.model.trim();
  if (model === '') return refuse('--model needs a model name');
  const effortAsked = options.effort == null ? null : options.effort.trim();
  if (effortAsked != null && !isEffortLevel(effortAsked)) {
    return refuse(
      `--effort ${JSON.stringify(effortAsked)} is not a level claude takes: ${EFFORT_LEVELS_TEXT}. Nothing was written.`,
    );
  }
  const knob = await sessionBeadsKnob(cwd, env);
  if (!knob.ok) return refuse(knob.reason);
  const selected = selectSession({env, selector: null, sessionIdOption: null});
  if (selected.kind === 'checkoutMissing') {
    return refuse(`this session's checkout ${selected.checkoutPath} is gone`);
  }
  if (selected.kind === 'failed' && saysBeadsLocked(selected.reason)) {
    return beadsLockedDeferral(selected.reason);
  }
  if (selected.kind !== 'found') return refuse(selected.reason);
  const {session} = selected;

  // home-base-1vcgs D2: a successor this session already names and that is
  // working now (or cannot be read) refuses here, before the gate, the
  // writes and the tab. handOff() below is told it was checked.
  const named = await checkNamedSuccessors({
    beadId: session.bead.id,
    labels: session.bead.labels,
    read: d.readSuccessorActivity ?? realSuccessorActivity({cwd, env, now}),
  });
  if (named.kind === 'refuse' && !options.dryRun) return refuse(named.reason);
  const earlierLine =
    named.kind === 'clear'
      ? earlierSuccessorsLine('This session', named.earlier)
      : null;

  // ---- the plan: every path and word, before anything is written ----
  const blockPath = join(
    threadsStateDir(env),
    'handoffs',
    `${session.sessionId}.md`,
  );
  // home-base-9ihcl.10: one read of this session's number, so the successor's
  // name, the old tab's title and the summary cannot disagree.
  const numbers = {
    own: ownHandoffNumber(
      session,
      realHandoffNumberReaders({env, fallbackDbs: [session.db]}),
    ),
  };
  const repoTag = sessionRepoTag(session, env);
  // home-base-l2ejg.11: the chain's name, from this session's own label: the
  // successor keeps it, and the summary says it.
  const chainNames = {chainNames: chainNamesKnob(cwd, env)};
  const name = successorNameOf(session, repoTag, numbers, chainNames);
  const oldTabTitle = oldTabTitleOf(session, repoTag, numbers, chainNames);
  const chain =
    successorMarks(session.bead.labels, numbers.own, chainNames).chain ?? null;
  // home-base-9ihcl.6: the short summary a handing-off session ends with.
  // home-base-eckbt D1, D2: the successor of a private session is private
  // itself. Its id is chosen here; the mark is written in step 2a, before
  // anything else is written, for the new tab and for a block Justin starts
  // by hand (exit 1, 3 or 4) alike.
  const privacy = childPrivacy({
    cwd,
    env,
    newSessionId: d.newSessionId,
    sources: [own, session.sessionId],
  });
  const privatePlan = privacy.kind === 'private' ? privacy : null;
  const privateStart = privatePlan == null ? null : privateStartOf(privatePlan);
  const summaryOf = (
    tab: HandoffSummaryTab,
    requests: HandoffRequestCount,
    blockFile: HandoffBlockFile,
  ): string =>
    handoffSummary(
      {
        blockFile,
        chain,
        focusRoot: focusRootOfCheckout(session.checkoutPath),
        own: numbers.own,
        privateStart,
        requests,
        sessionBeadId: session.bead.id,
        tab,
      },
      style,
    );
  const {autoPickup} = options.limits;
  const kickoff = kickoffText(
    blockPath,
    session.bead.id,
    // home-base-6n7my.2 D8: a mayor's successor is told to load the skill.
    mayorSuccessorSentence(session.bead.labels),
    {autoPickup},
  );
  // home-base-en116 D1 to D5: the successor keeps this session's model and
  // effort unless --model or --effort names another; what cannot be read is
  // not passed, and the output says why. The session is the one this runs
  // in (step 1 refused any other), so its transcript and environment are
  // this session's own.
  let ownRead: null | SessionModelRead = null;
  const ownModel = (): SessionModelRead =>
    (ownRead ??= readSessionModel(session.sessionId, env));
  const modelSetting = successorModelSetting(model, ownModel);
  const effortSetting = successorEffortSetting(effortAsked, () =>
    inheritedEffort(env, ownModel()),
  );
  const words = successorClaudeWords({
    continues: autoPickup ? session.bead.id : null,
    effort: effortSetting.value,
    kickoff,
    model: modelSetting.value,
    name,
    permissionMode: options.limits.permissionMode,
    sessionId: privatePlan?.childSessionId ?? null,
  });
  // home-base-en116: the kickoff is typed as a read of its file, beside the
  // block file, as `thread spawn` does (home-base-8vywn).
  const kickoffPath = handoffKickoffPath(env, session.sessionId);
  const command = successorCommand(words, {kickoffFile: kickoffPath});
  // home-base-8vywn: a typed line is cut at 1,024 bytes and a cut command
  // never runs. The name (typed twice), --model and --effort are typed; the
  // kickoff is not, since home-base-en116. Measured 2026-12-05 with these
  // functions, for an 80-character mayor title with autoPickup on, before the
  // kickoff moved to its file: 892 bytes with no flag, 931 with --model
  // claude-opus-5-5 --effort xhigh, 981 with home-base-eckbt's --session-id
  // too, 1,012 (refused) for a title holding an em dash and apostrophes, and
  // 1,000 (refused) for one of 320 real session titles. With the kickoff in
  // its file the same cases are 475 to 512 (the design field of
  // home-base-en116 has every number). Refused before the gate, so nothing is
  // written, dry run included.
  const tooLong = typedCommandTooLong(command);
  if (tooLong != null) {
    // home-base-eckbt: a private successor's --session-id is never dropped
    // to fit; the handoff is refused instead.
    const privateWords =
      privatePlan == null
        ? ''
        : ' The --session-id that keeps the successor private counts too, and is never dropped to fit.';
    return refuse(
      `${tooLong}. Use a shorter --model or session title.${privateWords} Nothing was written.`,
    );
  }

  // ---- 2. the gate ----
  // D4: one deadline for the gate and the pane lookup in step 3.
  const cmuxDeadlineAtMs = d.clock() + HANDOFF_GATE_DEADLINE_MS;
  const gate = await d.gate({
    cmuxDeadlineAtMs,
    cwd,
    dryRun: options.dryRun,
    env,
    limits: options.limits,
    now,
    session,
  });
  // D7: the pane lookup retries a timeout too. It shares d.run with
  // new-surface, which step 5 calls directly and never through this runner.
  const paneRunner = gateCmuxRunner(d.run, {
    deadlineAtMs: cmuxDeadlineAtMs,
    now: d.clock,
    retry: true,
    sleep: d.sleep,
  });

  if (options.dryRun) {
    const fields: Field[] = [
      {
        label: 'Gate',
        value:
          gate.kind === 'pass'
            ? 'passed'
            : `would ${gate.kind === 'deferred' ? 'defer' : 'refuse'}: ${gate.reason}: ${gate.detail}`,
      },
      // home-base-p05kz.3 item 8: a dry run needs no guard pass, but the line
      // says what a real run spelled this way would do.
      ...(gate.kind === 'pass' && gate.facts.guardPassNote != null
        ? [
            {
              label: 'Guard pass',
              value: `not valid, which a dry run does not need. A real run would refuse (guardNotSeen): ${gate.facts.guardPassNote}`,
            },
          ]
        : []),
      // home-base-2gi9h.7: an unknown usage reading that passes says so.
      ...(gate.kind === 'pass' && 'unknown' in gate.facts.usage
        ? [
            {
              label: 'Usage',
              value: `⚠️ unknown, and a real run would hand off anyway (usage.onUnknown is allow): ${gate.facts.usage.unknown}`,
            },
          ]
        : []),
      ...(named.kind === 'refuse'
        ? [
            {
              label: 'Successors',
              value: `a real run would refuse: ${named.reason}`,
            },
          ]
        : earlierLine == null
          ? []
          : [{label: 'Successors', value: earlierLine}]),
      {label: 'Session bead', value: session.bead.id},
      {label: 'Block file', value: blockPath},
      {label: 'Successor name', value: name},
      {label: 'Model', value: modelSetting.line},
      {label: 'Effort', value: effortSetting.line},
      {label: 'This tab after', value: oldTabTitle},
      // home-base-eckbt: only when private, so a public dry run is unchanged.
      ...(privatePlan == null
        ? []
        : [
            {
              label: 'Private',
              value: `${childPrivacyText(privatePlan)}. This dry run marked nothing; a real run picks its own id and marks it before anything is written.`,
            },
          ]),
    ];
    const workspaceId = env.CMUX_WORKSPACE_ID ?? '';
    const surfaceId = env.CMUX_SURFACE_ID ?? '';
    let argvText: string;
    if (gate.kind === 'refused') {
      argvText = 'none: the gate refuses, so nothing would open';
    } else if (gate.kind === 'deferred') {
      argvText = 'none: the gate defers, so nothing would open';
    } else if (workspaceId === '' || surfaceId === '') {
      argvText = 'none: not in a cmux pane';
    } else {
      const pane = await readPaneOfSurface(paneRunner, workspaceId, surfaceId);
      if (pane.kind === 'found') {
        argvText = JSON.stringify(
          fullCmuxArgv(
            env,
            newSurfaceArgs({
              checkoutPath: session.checkoutPath,
              command,
              paneId: pane.paneId,
              workspaceId,
            }),
          ),
        );
      } else if (pane.kind === 'unreadable' && pane.timedOut) {
        argvText = `none: cmux did not return this tab's pane in time, so a real run would defer (${pane.reason})`;
      } else {
        argvText = `none: this tab's pane was not found, so a real run would stop (${pane.reason})`;
      }
    }
    fields.push({label: 'cmux argv', value: argvText});
    if (options.limits.predecessor !== 'keep') {
      fields.push({
        label: 'Old tab when done',
        value: `${oldTabPlanWords(options.limits.predecessor)} (no watcher is started by a dry run)`,
      });
    }
    fields.push(
      {label: 'Kickoff file', value: `${kickoffPath} (not written: dry run)`},
      {label: 'Kickoff', value: kickoff},
    );
    return {
      exitCode: 0,
      launch: null,
      lines: [
        sectionHeader('Dry run: nothing written or opened', {
          color: style.color,
          emoji: '🔎',
        }),
        '',
        fieldLines(fields, {...style, indent}),
      ],
    };
  }

  // ---- 2a. the call ran inside the sandbox: a CALL error, not a gate
  // decision (home-base-mbnjv.9 design 3, fix-round F9). Exit 2, nothing
  // written: no handoff, no refusal recorded, so the corrected call can run.
  if (gate.kind === 'refused' && gate.ranInSandbox) {
    return {
      exitCode: 2,
      launch: null,
      lines: [
        `thread handoff: refused: ${gate.detail}. Nothing was written.`,
        '',
        ...SANDBOXED_CALL_INSTRUCTIONS,
      ],
    };
  }

  // ---- 2a'. home-base-eckbt D2: the successor's private mark, before the
  // handoff is recorded (exit 3 and 4 included: Justin starts that session
  // by hand from the block, which names this id) and before any tab opens.
  // FAIL CLOSED: exit 2, nothing written. ----
  if (privatePlan != null) {
    const refused = markSuccessorOrRefuse(privatePlan, env, now);
    if (refused != null) return refused;
  }

  // The handoff is still recorded when nothing opens (C2): the session may
  // have to stop, and then it needs its block.
  const handOffAndRecord = async (input: {
    exitCode: 3 | 4;
    message: string;
    record: () => RecordRefusalOutcome;
    /** What the summary says about the new tab (home-base-9ihcl.6). */
    tab: Extract<HandoffSummaryTab, {kind: 'deferred' | 'refused'}>;
  }): Promise<ThreadHandoffResult> => {
    const lines: string[] = [];
    const handed = await d.handOff({
      // dfilh.6 F2: the block says it was refused or deferred.
      blockStatus: {
        detail: input.tab.detail,
        kind: input.tab.kind,
        reason: input.tab.reason,
      },
      checkSuccessors: false,
      cwd,
      env,
      note: options.note,
      now,
      privateStart,
      sessionId: null,
      to: null,
    });
    if (handed.kind === 'refused') return refuse(handed.reason);
    if (handed.kind === 'failed' && saysBeadsLocked(handed.reason)) {
      return beadsLockedDeferral(handed.reason);
    }
    // home-base-dfilh.5 H1: the block file first, before anything is printed.
    const blockFile =
      handed.kind === 'handedOff'
        ? saveHandoffBlock(blockPath, handed.block)
        : null;
    if (handed.kind === 'failed') {
      lines.push(
        `⚠️ The handoff itself was NOT recorded: ${handed.reason}`,
        '',
      );
    } else {
      if (handed.block !== '') lines.push(handed.block, '');
      if (blockFile?.kind === 'failed')
        lines.push(blockFileLine(blockFile), '');
      if (earlierLine != null) lines.push(earlierLine, '');
      for (const failure of handed.followUpFailures) {
        lines.push(`⚠️ The session WAS marked handed off, but: ${failure}`);
      }
      if (handed.followUpFailures.length > 0) lines.push('');
    }
    const recorded = input.record();
    lines.push(
      recorded.kind === 'recorded'
        ? `Recorded on ${session.bead.id}: ${recorded.line}`
        : `⚠️ ${recorded.reason}`,
      '',
      input.message,
    );
    // home-base-9ihcl.6: only a session that WAS handed off ends with the
    // summary; one whose handoff was not recorded has nothing to summarise.
    if (handed.kind === 'handedOff' && blockFile != null) {
      lines.push(
        '',
        input.exitCode === 3
          ? HANDOFF_REFUSED_SUMMARY_NEXT
          : HANDOFF_DEFERRED_SUMMARY_NEXT,
        '',
        summaryOf(input.tab, handed.requests, blockFile),
      );
    }
    return {exitCode: input.exitCode, launch: null, lines};
  };
  const defer = (
    reason: HandoffDeferralReason,
    detail: string,
    message: string,
  ) =>
    handOffAndRecord({
      exitCode: 4,
      message,
      record: () =>
        d.recordDeferral({
          beadId: session.bead.id,
          db: session.db,
          detail,
          env,
          now,
          reason,
        }),
      tab: {detail, kind: 'deferred', reason},
    });

  // ---- 2b. refused: exit 3, and the refusal is final ----
  if (gate.kind === 'refused') {
    return await handOffAndRecord({
      exitCode: 3,
      message: gate.message,
      record: () =>
        d.recordRefusal({
          beadId: session.bead.id,
          db: session.db,
          detail: gate.detail,
          env,
          now,
          reason: gate.reason,
        }),
      tab: {detail: gate.detail, kind: 'refused', reason: gate.reason},
    });
  }

  // ---- 2c. deferred: exit 4, nothing was decided (home-base-89c8h.1 D6) ----
  if (gate.kind === 'deferred') {
    return await defer(gate.reason, gate.detail, gate.message);
  }

  // ---- 3. the caller's pane, read-only ----
  const workspaceId = gate.facts.workspaceId;
  const surfaceId = gate.facts.surfaceId;
  if (workspaceId == null || surfaceId == null) {
    return refuse(
      'the gate passed without a cmux pane (CMUX_WORKSPACE_ID or CMUX_SURFACE_ID is not set); nothing was written',
    );
  }
  const pane = await readPaneOfSurface(paneRunner, workspaceId, surfaceId);
  if (pane.kind === 'unreadable' && pane.timedOut) {
    const detail = `cmux did not return this tab's pane: ${pane.reason}`;
    return await defer(
      'cmuxSlow',
      detail,
      handoffDeferralMessage('cmuxSlow', detail),
    );
  }
  if (pane.kind !== 'found') {
    return refuse(
      `this tab's pane could not be found, so there is nowhere to open the successor: ${pane.reason}. Nothing was written.`,
    );
  }

  // ---- 4. the handoff, then the block file ----
  const handed = await d.handOff({
    // dfilh.6 F2: the tab opens next; a failure there is exit 1, said above
    // the block, and the block's Status line is corrected (dfilh.8,
    // `restated` below).
    blockStatus: {kind: 'newTab'},
    checkSuccessors: false,
    cwd,
    env,
    note: options.note,
    now,
    privateStart,
    sessionId: null,
    to: null,
  });
  if (handed.kind === 'refused') return refuse(handed.reason);
  if (handed.kind === 'failed' && saysBeadsLocked(handed.reason)) {
    return beadsLockedDeferral(handed.reason);
  }
  if (handed.kind === 'failed') {
    return {
      exitCode: 1,
      launch: null,
      lines: [
        `thread handoff: failed: ${handed.reason}. No successor was started.`,
      ],
    };
  }
  // home-base-dfilh.5 H1: the block file first, before anything is printed,
  // so the exit-1 and locked-database returns below have it too.
  const blockFile = saveHandoffBlock(blockPath, handed.block);
  // home-base-dfilh.8: every return below that starts no successor first
  // corrects the block's Status line, which says the next session is opening
  // in a new tab, and saves it again, so the file Justin is sent says what
  // happened. When the first save failed, no file holds the wrong words and
  // nothing is saved again, but the printed block is corrected all the same
  // (home-base-dfilh.13), so it never says the next session is opening.
  const restated = (status: HandoffBlockStatus): string[] => {
    const printed = (block: string, file: string): string[] => [
      ...(block === '' ? [] : ['', block]),
      '',
      file,
    ];
    if (blockFile.kind === 'failed') {
      const corrected = restatedBlock(handed.block, {kind: 'newTab'}, status);
      return [
        ...printed(corrected ?? handed.block, blockFileLine(blockFile)),
        ...(corrected == null && handed.block !== ''
          ? [
              '⚠️ The block above still says the next session is opening in a new tab: its Status line could not be found to correct.',
            ]
          : []),
      ];
    }
    const block = restatedBlock(handed.block, {kind: 'newTab'}, status);
    if (block == null) {
      return printed(
        handed.block,
        `⚠️ The handoff block is saved in ${blockPath}, but its Status line could not be found to correct: it still says the next session is opening in a new tab.`,
      );
    }
    const saved = saveHandoffBlock(blockPath, block);
    return printed(
      block,
      saved.kind === 'saved'
        ? blockFileLine(saved)
        : `⚠️ The corrected handoff block could NOT be saved to ${blockPath} (${saved.reason}): the file there still says the next session is opening in a new tab.`,
    );
  };
  const failed = (
    text: string,
    status: HandoffBlockStatus,
    extra: string[] = [],
  ): ThreadHandoffResult => ({
    exitCode: 1,
    launch: null,
    lines: [
      `thread handoff: failed: ${text}`,
      ...extra,
      ...restated(status),
      '',
      ...HANDOFF_STEP_FAILED_INSTRUCTIONS,
    ],
  });
  if (handed.followUpFailures.some((failure) => saysBeadsLocked(failure))) {
    const detail = `the session WAS marked handed off, but: ${handed.followUpFailures.join('; ')}. No successor was started`;
    return beadsLockedDeferral(
      detail,
      restated({detail, kind: 'deferred', reason: 'beadsLocked'}),
    );
  }
  if (handed.block === '' || handed.followUpFailures.length > 0) {
    return failed(
      `the session WAS marked handed off, but: ${handed.followUpFailures.join('; ')}. No successor was started.`,
      {
        detail: `a step after the handoff failed: ${handed.followUpFailures.join('; ')}`,
        kind: 'notStarted',
      },
    );
  }
  if (blockFile.kind === 'failed') {
    return failed(
      `writing ${blockPath} (the session WAS handed off; no successor was started): ${blockFile.reason}`,
      {detail: 'the block file could not be saved', kind: 'notStarted'},
    );
  }
  // home-base-en116: the kickoff the typed line reads back. Without it the
  // successor would start on an empty prompt, so no tab opens.
  const kickoffWritten = writeHandoffKickoff(kickoffPath, kickoff);
  if (kickoffWritten != null) {
    return failed(
      `writing the kickoff file ${kickoffPath} (the session WAS handed off; no successor was started): ${kickoffWritten}`,
      {detail: 'the kickoff file could not be saved', kind: 'notStarted'},
    );
  }

  // ---- 4b. F11: the launch record, BEFORE new-surface, so a second
  // handoff from this session is refused (alreadyHandedOff) even when this
  // one ends in exit 1 with its tab running. Not written: nothing opens.
  const launched = d.recordLaunch({
    beadId: session.bead.id,
    db: session.db,
    env,
    now,
    // home-base-en116 AC3: what the successor was started on, on the bead.
    text: `from tab ${surfaceId} into pane ${pane.paneId} of workspace ${workspaceId}, successor "${name}", model ${modelSetting.value ?? "claude's default"}, effort ${effortSetting.value ?? "claude's default"}`,
  });
  if (launched.kind === 'failed' && saysBeadsLocked(launched.reason)) {
    return beadsLockedDeferral(
      `the launch record could not be written (${launched.reason}). The session WAS handed off and no successor was started; the block is in ${blockPath}`,
      restated({
        detail: `the launch record could not be written (${launched.reason})`,
        kind: 'deferred',
        reason: 'beadsLocked',
      }),
    );
  }
  if (launched.kind === 'failed') {
    return failed(
      `the launch record could not be written (${launched.reason}), so a second handoff could not be stopped; no successor was started. The session WAS handed off; the block is in ${blockPath}.`,
      {
        detail: `the launch record could not be written, so no tab was opened (${launched.reason})`,
        kind: 'notStarted',
      },
    );
  }

  // ---- 5. the successor's tab ----
  const args = newSurfaceArgs({
    checkoutPath: session.checkoutPath,
    command,
    paneId: pane.paneId,
    workspaceId,
  });
  const opened = await d.run(args);
  const refs = opened.kind === 'ok' ? parseNewSurface(opened.stdout) : null;
  if (refs == null) {
    const cmux =
      opened.kind === 'failed'
        ? opened.reason
        : `cmux printed ${JSON.stringify(opened.stdout.trim())}`;
    // dfilh.8: cmux that failed outright opened no tab; one that timed out
    // or printed no tab may have opened one, so that is not claimed either way.
    const opensNothing = opened.kind === 'failed' && !opened.timedOut;
    return failed(
      `starting the successor (the session WAS handed off; the block is in ${blockPath}; no tab was confirmed): ${cmux}`,
      opensNothing
        ? {detail: `the new tab did not open (${cmux})`, kind: 'notStarted'}
        : {
            detail: `cmux did not confirm that the new tab opened (${cmux})`,
            kind: 'startUnconfirmed',
          },
    );
  }
  const launch: SuccessorLaunch = {
    blockPath,
    caller: {paneId: pane.paneId, surfaceId, workspaceId},
    name,
    successor: refs,
  };

  // ---- 6. the screen check: report a dialog, never answer it ----
  const screen = await waitForSuccessor({
    clock: d.clock,
    pollMs: d.successorPollMs,
    run: d.run,
    sleep: d.sleep,
    surfaceRef: refs.surfaceRef,
    timeoutMs: d.successorTimeoutMs,
    workspaceId,
  });
  if (screen.kind === 'dialog') {
    return {
      ...failed(
        `the successor tab ${refs.surfaceRef} ("${name}") is waiting on ${screen.label}. Nothing was answered and no key was sent: Justin answers it on the Mac. The session WAS handed off; the block is in ${blockPath}. The screen:`,
        {
          detail: `its tab ${refs.surfaceRef} ("${name}") is waiting on ${screen.label}, which Justin answers on the Mac`,
          kind: 'startUnconfirmed',
        },
        ['', ...quoteScreen(screen.text)],
      ),
      launch,
    };
  }
  if (screen.kind === 'timedOut') {
    const seconds = Math.round(screen.waitedMs / 1000);
    const last =
      screen.last.kind === 'read'
        ? ['', 'The last screen:', '', ...quoteScreen(screen.last.text)]
        : [];
    return {
      ...failed(
        `could not confirm the successor started within ${seconds} s (tab ${refs.surfaceRef}, "${name}"): ${screen.why}. The session WAS handed off; the block is in ${blockPath}.`,
        {
          detail: `its tab ${refs.surfaceRef} ("${name}") opened, but Claude Code was not seen there within ${seconds} s (${screen.why})`,
          kind: 'startUnconfirmed',
        },
        last,
      ),
      launch,
    };
  }

  // ---- (post-launch steps of mbnjv.3 / mbnjv.4 go here) ----

  // 7. mbnjv.3 (D8, C7): mark the caller's own tab handed off. The surface is
  // CMUX_SURFACE_ID as the gate read it, never the successor's or a guess. A
  // failed mark is cosmetic: the successor started, so the exit stays 0.
  // home-base-9ihcl.10: the title names this session and its successor, not
  // the successor's name (which put the next H number on the old tab).
  const mark = oldTabTitle;
  const marked = await renameTab(d.run, workspaceId, surfaceId, mark);
  const fields: Field[] = [
    {label: 'Block file', value: blockPath},
    {label: 'Successor tab', value: `${refs.surfaceRef} "${name}"`},
    {label: 'Model', value: modelSetting.line},
    {label: 'Effort', value: effortSetting.line},
    {
      label: 'This tab',
      value:
        marked.kind === 'ok'
          ? `renamed "${mark}"`
          : `⚠️ not marked handed off: ${marked.reason}`,
    },
    {label: 'Workspace', value: workspaceId},
    ...(earlierLine == null ? [] : [{label: 'Successors', value: earlierLine}]),
  ];

  // 8. mbnjv.4 (D6, C6): exit or close the caller's own tab, but only from a
  // detached watcher and only after the handshake. keep starts nothing. The
  // tab is CMUX_SURFACE_ID as the gate read it (surfaceId above), never the
  // successor's or a lookup. A watcher that does not start keeps the tab
  // (the cautious side) and is said here and on the bead; the exit stays 0.
  const mode = options.limits.predecessor;
  const successorTab =
    mode === 'keep'
      ? null
      : await readSurfaceIdOfRef(d.run, workspaceId, refs.surfaceRef);
  if (
    mode !== 'keep' &&
    successorTab != null &&
    successorTab.kind !== 'found'
  ) {
    // F10 + F6: without the new tab's uuid the successor's link cannot be
    // verified, and the tombstone would need an unmeasured focus command. No
    // watcher: the tab is kept, and that is said here and on the bead.
    const why = `the new tab's id could not be read (${successorTab.reason}), so the successor's link could not be verified and no focus command could be written`;
    const text = `predecessor kept: no watcher was started: ${why}`;
    const noted = appendSessionNote({
      beadId: session.bead.id,
      db: session.db,
      env,
      now,
      text,
    });
    appendPredecessorLog(predecessorLogPath(env), {
      at: now.toISOString(),
      beadId: session.bead.id,
      detail: text,
      event: 'startFailed',
      mode,
      note: noted.kind === 'recorded' ? 'recorded' : noted.reason,
      sessionId: session.sessionId,
      surfaceId,
      workspaceId,
    });
    fields.push({
      label: 'Old tab when done',
      value: `⚠️ kept: ${why}${noted.kind === 'recorded' ? '' : ` (and not noted on ${session.bead.id}: ${noted.reason})`}`,
    });
  } else if (mode !== 'keep' && successorTab?.kind === 'found') {
    const focusCommand = focusCommandOf(successorTab.surfaceId, workspaceId);
    const watch: PredecessorWatch = {
      caller: {
        beadId: session.bead.id,
        db: session.db,
        sessionId: session.sessionId,
        surfaceId,
        workspaceId,
      },
      handedOffAt: now.toISOString(),
      logPath: predecessorLogPath(env),
      mode,
      pollMs: PREDECESSOR_POLL_MS,
      settleMs: PREDECESSOR_SETTLE_MS,
      successor: {
        name,
        surfaceId: successorTab.surfaceId,
        surfaceRef: refs.surfaceRef,
      },
      timeoutMs: PREDECESSOR_TIMEOUT_MS,
      tombstone: tombstoneLines({
        focusCommand,
        handedOffAt: now,
        sessionId: session.sessionId,
        successorName: name,
      }),
    };
    const started = d.startWatcher(watch, env);
    if (started.kind === 'started') {
      // F19: the bead says a watcher runs, so one that dies before any
      // outcome still left a trace; a failed `started` log line is named.
      const noted = appendSessionNote({
        beadId: session.bead.id,
        db: session.db,
        env,
        now,
        text: watcherStartedNote({
          logError: started.logError,
          logPath: watch.logPath,
          mode,
          pid: started.pid,
          successorSurfaceId: successorTab.surfaceId,
        }),
      });
      const problems = [
        ...(started.logError == null
          ? []
          : [`the started line was NOT logged: ${started.logError}`]),
        ...(noted.kind === 'recorded'
          ? []
          : [`not noted on ${session.bead.id}: ${noted.reason}`]),
      ];
      fields.push({
        label: 'Old tab when done',
        value: `${oldTabPlanWords(mode)} (watcher pid ${started.pid ?? '?'}; log ${watch.logPath})${problems.length === 0 ? '' : ` ⚠️ ${problems.join('; ')}`}`,
      });
    } else {
      const text = `predecessor kept: the watcher did not start: ${started.reason}`;
      const noted = appendSessionNote({
        beadId: session.bead.id,
        db: session.db,
        env,
        now,
        text,
      });
      appendPredecessorLog(watch.logPath, {
        at: now.toISOString(),
        beadId: session.bead.id,
        detail: text,
        event: 'startFailed',
        mode,
        note: noted.kind === 'recorded' ? 'recorded' : noted.reason,
        sessionId: session.sessionId,
        surfaceId,
        workspaceId,
      });
      fields.push({
        label: 'Old tab when done',
        value: `⚠️ kept: the watcher that would ${mode === 'exit' ? 'exit' : 'close'} it did not start: ${started.reason}${noted.kind === 'recorded' ? '' : ` (and not noted on ${session.bead.id}: ${noted.reason})`}`,
      });
    }
  }
  // home-base-2gi9h.7: an unknown usage reading passed only because
  // usage.onUnknown is allow. Say so on screen and on the bead.
  if ('unknown' in gate.facts.usage) {
    const unknown = gate.facts.usage.unknown;
    const noted = appendSessionNote({
      beadId: session.bead.id,
      db: session.db,
      env,
      now,
      text: `usage unknown at handoff; handed off anyway because componentConfig.thread.handoff.usage.onUnknown is allow: ${unknown}`,
    });
    fields.push({
      label: 'Usage',
      value: `⚠️ unknown, handed off anyway (usage.onUnknown is allow): ${unknown}${noted.kind === 'recorded' ? '' : ` (not noted on ${session.bead.id}: ${noted.reason})`}`,
    });
  }
  return {
    exitCode: 0,
    launch,
    lines: [
      sectionHeader('Successor started', {color: style.color, emoji: '🤝'}),
      '',
      fieldLines(fields, {...style, indent}),
      '',
      SUCCESSOR_STARTED_NEXT,
      '',
      summaryOf({kind: 'opened'}, handed.requests, blockFile),
    ],
  };
}

/** What exit 0 with no tab tells the caller (fix round F1). */
export const HANDOFF_NO_TAB_SUMMARY_NEXT =
  'No new tab was opened: componentConfig.thread.handoff.successor is off. Your final message is the summary below, as printed, in place of the status block, and you send the block file it names with SendUserFile, so Justin can start the next session from it. Never paste the handoff block from this output.';

/**
 * The switch-off ending (fix round F1): save the block file, then on exit 0
 * the instruction and the summary; on exit 1 or 4 only the file's line.
 */
function noTabEnding(input: {
  block: string;
  cwd: string;
  env: EnvLike;
  exitCode: number;
  /** home-base-eckbt D3: the summary's Private line; null: none. */
  privateStart: null | PrivateStart;
  requests: HandoffRequestCount;
  sessionId: null | string;
  style: OutputStyle;
}): string[] {
  const {env} = input;
  const selected = selectSession({
    env,
    selector: null,
    sessionIdOption: input.sessionId,
  });
  if (selected.kind !== 'found') {
    const why =
      selected.kind === 'checkoutMissing'
        ? `this session's checkout ${selected.checkoutPath} is gone`
        : selected.reason;
    return ['', `⚠️ The handoff block could NOT be saved: ${why}`];
  }
  const {session} = selected;
  const blockFile = saveHandoffBlock(
    join(threadsStateDir(env), 'handoffs', `${session.sessionId}.md`),
    input.block,
  );
  if (input.exitCode !== 0) return ['', blockFileLine(blockFile)];
  const own = ownHandoffNumber(
    session,
    realHandoffNumberReaders({env, fallbackDbs: [session.db]}),
  );
  const chainNames = {chainNames: chainNamesKnob(input.cwd, env)};
  return [
    ...(blockFile.kind === 'failed' ? ['', blockFileLine(blockFile)] : []),
    '',
    HANDOFF_NO_TAB_SUMMARY_NEXT,
    '',
    handoffSummary(
      {
        blockFile,
        chain:
          successorMarks(session.bead.labels, own, chainNames).chain ?? null,
        focusRoot: focusRootOfCheckout(session.checkoutPath),
        own,
        privateStart: input.privateStart,
        requests: input.requests,
        sessionBeadId: session.bead.id,
        tab: {kind: 'noTab'},
      },
      input.style,
    ),
  ];
}

/** The readers the compaction gate calls (runCompactionGate). */
export type CompactionGateReaders = Pick<
  HandoffGateReaders,
  'chain' | 'compactions' | 'killSwitch' | 'quota' | 'quotaLog' | 'usage'
>;

/** What the compaction route did with a `thread handoff`. */
export type CompactionRouteOutcome =
  /** It handled the call; this is the whole answer. */
  | {kind: 'handled'; result: ThreadHandoffResult}
  /** Not here: the old paths go on exactly as before. */
  | {kind: 'notHere'}
  /**
   * home-base-5igc3.68.5 D9: a session that is not a mayor, where the
   * compact-handoff mod has not recorded that it loaded. Nothing was written;
   * the tab path runs as it did before home-base-5igc3.68.1. `reason` is for
   * the dry run.
   */
  | {kind: 'tabFallback'; reason: string};

/**
 * home-base-5igc3.68.5 D8: a non-mayor handoff by compaction that its gate
 * refused (exit 3) or deferred (exit 4) ends as the tab path's does
 * (handOffAndRecord in handoffWithSuccessor): the handoff recorded with the
 * block's Status saying refused or deferred, the block file saved, the
 * refusal or deferral recorded on the bead, the gate's message, then the
 * summary. No compaction request and no "handed off by compaction" note: this
 * session is still the live one, and Justin starts the next one by hand from
 * the block, private when this one is (home-base-eckbt D2, as on the tab path).
 */
async function stoppedCompactionHandoff(input: {
  chain: null | string;
  cwd: string;
  env: EnvLike;
  exitCode: 3 | 4;
  message: string;
  note: null | string;
  now: Date;
  own: HandoffNumber;
  record: () => RecordRefusalOutcome;
  session: FoundSession;
  style: OutputStyle;
  tab: Extract<HandoffSummaryTab, {kind: 'deferred' | 'refused'}>;
}): Promise<ThreadHandoffResult> {
  const {cwd, env, now, session} = input;
  const privacy = childPrivacy({
    cwd,
    env,
    newSessionId: randomUUID,
    sources: [env.CLAUDE_CODE_SESSION_ID, session.sessionId],
  });
  const privatePlan = privacy.kind === 'private' ? privacy : null;
  if (privatePlan != null) {
    const refused = markSuccessorOrRefuse(privatePlan, env, now);
    if (refused != null) return refused;
  }
  const privateStart = privatePlan == null ? null : privateStartOf(privatePlan);
  const handed = await handOff({
    blockStatus: {
      detail: input.tab.detail,
      kind: input.tab.kind,
      reason: input.tab.reason,
    },
    checkSuccessors: false,
    cwd,
    env,
    note: input.note,
    now,
    privateStart,
    sessionId: session.sessionId,
    to: null,
  });
  if (handed.kind === 'refused') return refuse(handed.reason);
  if (handed.kind === 'failed' && saysBeadsLocked(handed.reason)) {
    return beadsLockedDeferral(handed.reason);
  }
  const lines: string[] = [];
  const blockFile =
    handed.kind === 'handedOff'
      ? saveHandoffBlock(
          join(threadsStateDir(env), 'handoffs', `${session.sessionId}.md`),
          handed.block,
        )
      : null;
  if (handed.kind === 'failed') {
    lines.push(`⚠️ The handoff itself was NOT recorded: ${handed.reason}`, '');
  } else {
    if (handed.block !== '') lines.push(handed.block, '');
    if (blockFile?.kind === 'failed') lines.push(blockFileLine(blockFile), '');
    for (const failure of handed.followUpFailures) {
      lines.push(`⚠️ The session WAS marked handed off, but: ${failure}`);
    }
    if (handed.followUpFailures.length > 0) lines.push('');
  }
  const recorded = input.record();
  lines.push(
    recorded.kind === 'recorded'
      ? `Recorded on ${session.bead.id}: ${recorded.line}`
      : `⚠️ ${recorded.reason}`,
    '',
    input.message,
  );
  if (handed.kind === 'handedOff' && blockFile != null) {
    lines.push(
      '',
      input.exitCode === 3
        ? HANDOFF_REFUSED_SUMMARY_NEXT
        : HANDOFF_DEFERRED_SUMMARY_NEXT,
      '',
      handoffSummary(
        {
          blockFile,
          chain: input.chain,
          focusRoot: focusRootOfCheckout(session.checkoutPath),
          own: input.own,
          privateStart,
          requests: handed.requests,
          sessionBeadId: session.bead.id,
          tab: input.tab,
        },
        input.style,
      ),
    );
  }
  return {exitCode: input.exitCode, launch: null, lines};
}

/**
 * The compaction route (home-base-13h2s.7.9), called only with
 * componentConfig.thread.handoff.compact on and no --to. Every session whose
 * bead can be read is in scope, mayor or not (home-base-5igc3.68.1; until
 * 2026-12-13 only a mayor was). `notHere`: the session's bead cannot be read
 * (the old paths then say why), so `thread handoff` goes on exactly as
 * before.
 *
 * home-base-5igc3.68.5, for a session WITHOUT session-role:mayor:
 * - D9: when the compact-handoff mod has not recorded that it loaded, it
 *   writes nothing and answers `tabFallback`: the tab path runs, with its own
 *   full gate, as before home-base-5igc3.68.1. A mayor still files the P0
 *   question asking Justin to type /compact.
 * - D8: before anything is written, the compaction gate (runCompactionGate:
 *   the kill switch, usage, the pacing hold, the unattended count with this
 *   session's compactions, the spend quota). A refusal is exit 3 and a
 *   deferral exit 4, ended as on the tab path (stoppedCompactionHandoff).
 * A mayor's route runs no gate (D3): Justin attends the mayor.
 */
export async function compactionRoute(input: {
  cwd: string;
  deps?: CompactionHandoffDeps;
  env: EnvLike;
  /** Tests: replace some of the compaction gate's real readers. */
  gateReaders?: Partial<CompactionGateReaders>;
  limits: ResolvedHandoffConfig;
  options: ThreadHandoffCommandOptions;
}): Promise<CompactionRouteOutcome> {
  const {cwd, env, options} = input;
  const selected = selectSession({
    env,
    selector: null,
    sessionIdOption: options.sessionId,
  });
  if (selected.kind !== 'found') return {kind: 'notHere'};
  const {session} = selected;
  const {COMPACT_TRIAL_ENV, compactScope} = await import('./compact');
  const scope = compactScope({
    // A trial copy's variable does not route a real handoff (D2 is for hooks).
    env: {...env, [COMPACT_TRIAL_ENV]: undefined},
    knob: () => true,
    role: () => ({kind: 'read', labels: session.bead.labels}),
  });
  if (scope.kind !== 'on') return {kind: 'notHere'};
  const handled = (result: ThreadHandoffResult): CompactionRouteOutcome => ({
    kind: 'handled',
    result,
  });

  const compaction = await import('./handoff-compaction');
  const deps = input.deps ?? (await compaction.realCompactionHandoffDeps());
  const mayor = session.bead.labels.includes(MAYOR_ROLE_LABEL);
  // D9: first, so such a session takes the tab path exactly as before
  // 5igc3.68.1, its own refusals (--session, --model) included.
  if (!mayor && !deps.modLoaded({env, sessionId: session.sessionId})) {
    return {
      kind: 'tabFallback',
      reason: `the compact-handoff mod has not recorded that it loaded in this session (${compaction.modMarkerPath(env, session.sessionId)} is missing), and this session is not a mayor, so it hands off in a new tab as before`,
    };
  }

  const own = env.CLAUDE_CODE_SESSION_ID ?? '';
  if (session.sessionId !== own) {
    return handled(
      refuse(
        `--session ${session.sessionId} is not the session this runs in (${own === '' ? 'CLAUDE_CODE_SESSION_ID is not set' : own}). A handoff by compaction compacts the tab it runs in, so it hands off only that session. Nothing was written.`,
      ),
    );
  }
  if (options.model != null || options.effort != null) {
    const flag = options.model != null ? '--model' : '--effort';
    return handled(
      refuse(
        `${flag} names a successor’s ${flag === '--model' ? 'model' : 'effort'}, and a handoff by compaction starts no successor. Nothing was written.`,
      ),
    );
  }
  const now = options.now ?? new Date();
  // D8: the chain-level gate, before anything is written; the mayor runs none.
  const gate: CompactionGateResult | null = mayor
    ? null
    : await runCompactionGate({
        limits: input.limits,
        now,
        readers: {
          ...realChainLevelReaders({
            cwd,
            env,
            fallbackDbs: [session.db],
            sessionBeadId: session.bead.id,
          }),
          compactions: () =>
            compactionsSinceJustinTyped({env, sessionId: session.sessionId}),
          ...input.gateReaders,
        },
      });
  if (options.dryRun) {
    return handled({
      exitCode: 0,
      launch: null,
      lines: compaction.compactionDryRunLines({
        env,
        gate,
        limits: input.limits,
        modLoaded: deps.modLoaded({env, sessionId: session.sessionId}),
        session,
      }),
    });
  }
  const numbers = realHandoffNumberReaders({env, fallbackDbs: [session.db]});
  const ownNumber = ownHandoffNumber(session, numbers);
  const chainNames = {chainNames: chainNamesKnob(cwd, env)};
  const chain =
    successorMarks(session.bead.labels, ownNumber, chainNames).chain ?? null;
  const style = options.style ?? outputStyle();
  if (gate != null && gate.kind !== 'pass') {
    const stopped = {
      chain,
      cwd,
      env,
      note: options.note,
      now,
      own: ownNumber,
      session,
      style,
    };
    if (gate.kind === 'refused') {
      return handled(
        await stoppedCompactionHandoff({
          ...stopped,
          exitCode: 3,
          message: gate.message,
          record: () =>
            recordRefusal({
              beadId: session.bead.id,
              db: session.db,
              detail: gate.detail,
              env,
              now,
              reason: gate.reason,
            }),
          tab: {detail: gate.detail, kind: 'refused', reason: gate.reason},
        }),
      );
    }
    return handled(
      await stoppedCompactionHandoff({
        ...stopped,
        exitCode: 4,
        message: gate.message,
        record: () =>
          recordDeferral({
            beadId: session.bead.id,
            db: session.db,
            detail: gate.detail,
            env,
            now,
            reason: gate.reason,
          }),
        tab: {detail: gate.detail, kind: 'deferred', reason: gate.reason},
      }),
    );
  }
  const result = await compaction.handOffByCompaction({
    chain,
    cwd,
    deps,
    env,
    note: options.note,
    now,
    own: ownNumber,
    session,
    style,
  });
  // home-base-2gi9h.7, as on the tab path: an unknown usage reading passed
  // only because usage.onUnknown is allow, and the output says so.
  if (gate?.kind === 'pass' && 'unknown' in gate.facts.usage) {
    return handled({
      ...result,
      lines: [
        `⚠️ Usage unknown, handed off by compaction anyway (usage.onUnknown is allow): ${gate.facts.usage.unknown}`,
        '',
        ...result.lines,
      ],
    });
  }
  return handled(result);
}

/**
 * Every `thread handoff` that the compaction route does not handle, exactly
 * as before home-base-13h2s.7.9: the successor switch off (handOff and the
 * block file), `--to`, or handoffWithSuccessor.
 */
async function tabHandoffCommand(
  options: ThreadHandoffCommandOptions,
  deps: Partial<HandoffSuccessorDeps>,
  config: ResolvedThreadConfig,
): Promise<ThreadHandoffResult> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const {handoff} = config;
  const to = options.to?.trim() ?? '';

  if (!handoff.successor) {
    // A problem that names the knob may be why it reads as off; nothing else
    // is printed, so a clean config prints exactly what it did before.
    const problems = config.problems
      .filter((problem) => problem.includes('thread.handoff'))
      .map((problem) => `⚠️ config: ${problem}`);
    if (options.dryRun || options.model != null || options.effort != null) {
      const flag = options.dryRun
        ? '--dry-run'
        : options.model != null
          ? '--model'
          : '--effort';
      return {
        exitCode: 2,
        launch: null,
        lines: [
          ...problems,
          `thread handoff: refused: ${flag} needs componentConfig.thread.handoff.successor on (it is off, resolved from: ${handoff.successorSource}). Nothing was written.`,
        ],
      };
    }
    // home-base-eckbt D3: with the switch off Justin starts the next session
    // by hand from the block. When the session handing off (or the one
    // running this) is private, the next one's id is marked now and the block
    // and the summary say how to start it. `--to` starts nothing: the
    // successor already exists.
    const privacy =
      to === ''
        ? childPrivacy({
            cwd,
            env,
            newSessionId: deps.newSessionId ?? randomUUID,
            sources: [env.CLAUDE_CODE_SESSION_ID, options.sessionId],
          })
        : ({kind: 'none'} as const);
    const privateStart =
      privacy.kind === 'private' ? privateStartOf(privacy) : null;
    if (privacy.kind === 'private') {
      const refused = markSuccessorOrRefuse(
        privacy,
        env,
        options.now ?? new Date(),
      );
      if (refused != null) {
        return {...refused, lines: [...problems, ...refused.lines]};
      }
    }
    const outcome = await (deps.handOff ?? handOff)({
      // Fix round F2: no tab opens with the switch off. `--to` links a
      // successor that already exists, so it keeps the derived status.
      ...(to === '' ? {blockStatus: {kind: 'noTab'} as const} : {}),
      cwd: options.cwd,
      env: options.env,
      note: options.note,
      now: options.now,
      ...(privateStart == null ? {} : {privateStart}),
      sessionId: options.sessionId,
      to: options.to,
    });
    const described = describeHandoffOutcome(outcome);
    if (to !== '' || outcome.kind !== 'handedOff') {
      return {
        exitCode: described.exitCode,
        launch: null,
        lines: [...problems, ...described.lines],
      };
    }
    // Fix round F1: the block file and the summary, as for every other
    // recorded handoff (dfilh.5 H1).
    return {
      exitCode: described.exitCode,
      launch: null,
      lines: [
        ...problems,
        ...described.lines,
        ...noTabEnding({
          block: outcome.block,
          cwd,
          env,
          exitCode: described.exitCode,
          privateStart,
          requests: outcome.requests,
          sessionId: options.sessionId,
          style: options.style ?? outputStyle(),
        }),
      ],
    };
  }

  const problems = config.problems.map((problem) => `⚠️ config: ${problem}`);
  if (to !== '') {
    if (options.dryRun || options.model != null || options.effort != null) {
      return {
        exitCode: 2,
        launch: null,
        lines: [
          ...problems,
          'thread handoff: refused: --to links a successor that already exists, so --dry-run, --model and --effort do not apply. Nothing was written.',
        ],
      };
    }
    const outcome = await (deps.handOff ?? handOff)({
      cwd: options.cwd,
      env: options.env,
      note: options.note,
      now: options.now,
      sessionId: options.sessionId,
      to: options.to,
    });
    const described = describeHandoffOutcome(outcome);
    return {
      exitCode: described.exitCode,
      launch: null,
      lines: [...problems, ...described.lines],
    };
  }
  const result = await handoffWithSuccessor(
    {...options, limits: handoff},
    deps,
  );
  return {...result, lines: [...problems, ...result.lines]};
}

/**
 * `thread handoff`, routed by the knob (D10). OFF: today's handOff() and
 * describeHandoffOutcome(), untouched. ON: --to links only, as today; every
 * other call goes through handoffWithSuccessor.
 */
export async function threadHandoffCommand(
  options: ThreadHandoffCommandOptions,
  deps: Partial<HandoffSuccessorDeps> = {},
): Promise<ThreadHandoffResult> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  // Behind an await import: config pulls in zod (command.ts's header).
  const {resolveThreadConfig} = await import('./config');
  const config = resolveThreadConfig({cwd, env});
  const {handoff} = config;
  const to = options.to?.trim() ?? '';

  // home-base-13h2s.7.9 (epic home-base-13h2s.7 D3c): with
  // componentConfig.thread.handoff.compact on, a session hands off by
  // compaction in its own tab: every session whose bead can be read, mayor or
  // not, since home-base-5igc3.68.1. This runs before the successor switch is
  // read, so it applies with that switch off too. Off, `--to`, or a bead that
  // cannot be read: nothing below changes, byte for byte.
  // home-base-5igc3.68.5 D9: a non-mayor whose compact-handoff mod has not
  // recorded that it loaded also goes on below, as before 5igc3.68.1; only
  // its dry run says why, in one line above the tab path's own.
  if (handoff.compact && to === '') {
    const routed = await compactionRoute({cwd, env, limits: handoff, options});
    if (routed.kind === 'handled') return routed.result;
    if (routed.kind === 'tabFallback' && options.dryRun) {
      const result = await tabHandoffCommand(options, deps, config);
      return {
        ...result,
        lines: [
          `- Not by compaction: ${routed.reason}. The tab handoff's dry run follows.`,
          '',
          ...result.lines,
        ],
      };
    }
  }
  return await tabHandoffCommand(options, deps, config);
}

export async function runThreadHandoffCommand(
  options: ThreadHandoffCommandOptions,
): Promise<number> {
  const {exitCode, lines} = await threadHandoffCommand(options);
  const write = exitCode === 0 ? console.log : console.error;
  for (const line of lines) write(line);
  return exitCode;
}
