/**
 * `thread stop-check` — the Stop hook that will not let a hand-written status
 * report pass as a recorded one (home-base-p1uj.15).
 *
 * WHY IT EXISTS. The adoption sample taken on 2026-09-14 (in p1uj.15's notes)
 * measured 9 recorded reports out of 48 written since the tool shipped. Before
 * the sandbox allowlist landed, the rule's own fallback explains most of that —
 * `thread prepare` printed SANDBOX DENIED and the agent correctly wrote text
 * instead. After it, the failure mode changed shape: four of five report-ending
 * sessions never called `thread prepare` AT ALL, with the rule text sitting in
 * the transcript. A rule that is read and not followed needs something
 * deterministic behind it, and Stop is the only event that fires exactly when a
 * report has been written and not yet handed over.
 *
 * WHAT IT DECIDES. Exactly one thing: the turn's final assistant text LOOKS like
 * a status report (the 🛑 run above it and the 🕉️ run below it) and this
 * session has archived no report since Justin's last message. Everything else
 * passes. It never reads the bead store, never runs bd, and never writes
 * anything except its own one-byte marker.
 *
 * THE CONTRACT, VERIFIED 2026-09-14 against https://code.claude.com/docs/en/hooks.md
 * (quoted in p1uj.15's notes):
 *
 *  - stdin JSON carries `session_id`, `prompt_id`, `transcript_path`, `cwd`,
 *    `hook_event_name`, `last_assistant_message`, `stop_hook_active`, and
 *    `agent_id`/`agent_type` ONLY when the hook fires inside a subagent.
 *  - "`last_assistant_message`: Text of the final assistant message in this
 *    turn, available on `Stop` and `SubagentStop` hooks so you can inspect what
 *    Claude just said before deciding whether to let it stop." The transcript
 *    file lags the in-memory turn, so the final text comes from HERE and never
 *    from the transcript.
 *  - Exit 2 on Stop: "Prevents Claude from stopping, continues the conversation.
 *    Stderr shown to Claude as a system message." And: "exit 2 blocks whether or
 *    not you print JSON … Claude Code still reads any valid JSON output on
 *    stdout."
 *  - JSON: "A `Stop` or `SubagentStop` hook can return `"decision": "block"`
 *    with `"reason"` to prevent Claude from finishing and force another turn.
 *    When a Stop hook blocks, Claude Code sets `stop_hook_active: true` on the
 *    next `Stop` hook input to help you avoid infinite loops… If a hook blocks
 *    and you want Claude to see context about why, use `systemMessage` or
 *    `additionalContext` instead of relying on the reason alone, since the
 *    blocking reason is for Claude Code's internal logging and doesn't reach the
 *    model unless you repeat it in a message field."
 *
 * So a block is all three at once: exit 2, the reason on stderr (the documented
 * channel that reaches the model), and the JSON decision on stdout with the same
 * text repeated in `systemMessage` (the documented channel for the case where a
 * future version prefers JSON to stderr). The duplication is deliberate and
 * costs one repeated sentence; the alternative is a blocked turn that cannot see
 * why it was blocked, which would be a loop.
 *
 * EVERY WAY THIS PASSES. The knob is off; the payload is a subagent's; Claude
 * Code already told us we blocked this turn; our own marker says we blocked this
 * turn; the text is not a report; the session id is missing; the transcript
 * could not be read; the archive could not be read; the archive is newer than
 * Justin's last message; the marker could not be written. Nine of those ten are
 * ordinary, and one — "the marker could not be written" — is the rule-6 guard:
 * a block we cannot stop ourselves from repeating is not a block worth making.
 *
 * IT MUST FAIL SOFT EVERYWHERE. The hook is installed per repo in
 * `.claude/settings.json`, which travels to cloud and web sessions where there
 * is no justin-sdk on PATH and no way to record a report at all. A `bunx` that
 * cannot resolve the package exits non-zero with its own message — NOT 2 — so
 * nothing is blocked, which is the behaviour those sessions need. Inside this
 * process the same rule holds: every unexpected throw returns 0.
 */

import type {ArchiveProbe} from './archive';
import type {ThreadEnforceMode} from './defaults';
import type {EnvLike} from './paths';

import {appendFileSync, mkdirSync, readFileSync} from 'fs';
import {dirname} from 'path';

import {
  BODY_COLUMN,
  DETAIL_COLUMN,
  outputStyle,
  pad,
  padEndWidth,
  paint,
  sectionHeader,
  spacedList,
} from '../cli-style';
import {stopBlockJson} from '../hook-output';
import {SDK_RUN} from '../sdk-invocation';
import {
  newestArchivedReportAt,
  stopCheckLogPath,
  stopMarkExists,
  writeStopMark,
} from './archive';
import {resolveThreadConfig} from './config';
import {markReportsShown, readTurnEnds} from './report-snapshots';
import {THREAD_DEFAULT_ENFORCE_MIN_TURN_MINUTES} from './defaults';
import {findTranscript} from './facts';
import {readModPending, reportByModMode} from './mod-report-state';
import {sessionBudgetPaused} from './budget-brake-state';
import {sessionBraked} from './quota-brake-state';
import {
  forEachTranscriptLine,
  substantiveUserText,
} from './transcript-messages';
import {
  decideTrimGuard,
  readStatusBlocks,
  trimGuardEarlyPass,
} from './trim-guard';

/**
 * How many delimiter glyphs in a row count as a report rule line.
 *
 * Three, not one: the template prints 28 and 29 of them, so any real report
 * clears this easily, while a single 🛑 is ordinary prose ("🛑 Blocked on you"
 * is a stop-reason badge that appears mid-report and in plenty of messages that
 * are not reports). The asymmetry decides the number — a false positive blocks a
 * turn that did nothing wrong, a false negative merely leaves today's behaviour
 * in place.
 */
export const RULE_RUN_MIN = 3;

const LEADING_RULE = new RegExp(`^\\s*🛑{${RULE_RUN_MIN},}`, 'u');
const TRAILING_RULE = new RegExp(`(?:🕉️){${RULE_RUN_MIN},}\\s*$`, 'u');

/**
 * Does this text carry the status report's delimiters?
 *
 * BOTH ends are required. The top rule alone appears on any message that opens
 * with the stop-reason banner; the pair is what the template mandates and what
 * every renderer emits, so requiring both is the conservative test.
 *
 * Note what this deliberately does NOT look at: the `Answer: bun run justin-sdk thread
 * answer <id>` line that a recorded report contains. That line is text like any
 * other and a hand-written report can copy it, so it proves nothing. The proof
 * is the archive timestamp, below.
 */
export function looksLikeStatusReport(text: string | null): boolean {
  if (text == null || text === '') return false;
  return LEADING_RULE.test(text) && TRAILING_RULE.test(text);
}

/**
 * Which branch decided.
 *
 * The first ten are `decideStopCheck`'s own returns, one each. The last three
 * belong to the IO wrapper and exist so a failure can never borrow another
 * branch's name: "the payload was unreadable", "the loop guard could not be
 * written" and "something threw" all pass, but they are three different facts
 * and reporting any of them as `archiveUnknown` would be the exact conflation
 * rule 6 forbids.
 */
export type StopCheckWhy =
  | 'knobOff'
  | 'quotaBraked'
  | 'budgetPaused'
  | 'subagent'
  | 'stopHookActive'
  | 'markerPresent'
  | 'notAReport'
  | 'noSessionId'
  | 'lastUserMessageUnknown'
  | 'archiveUnknown'
  | 'archiveNewer'
  | 'notRecorded'
  // K12 `workTurns` only (k0b8n.11): a non-report yield after real work.
  | 'turnUnknown'
  | 'lightTurn'
  | 'workTurnCommitted'
  | 'workTurnLong'
  // home-base-eoesm.3: a session in mod mode, whose report the mod shows.
  | 'reportByMod'
  | 'unreadablePayload'
  | 'markerWriteFailed'
  | 'internalFailure'
  // The trim guard (home-base-7761p.23 D9), with `trimGuard` on. It also reuses
  // subagent, quotaBraked, stopHookActive, markerPresent, noSessionId,
  // lastUserMessageUnknown and markerWriteFailed, which mean the same there.
  | 'trimGuardNoBlock'
  | 'trimGuardMatchLatest'
  | 'trimGuardMatchEarlier'
  | 'trimGuardNoSaved'
  | 'trimGuardUnknown'
  | 'trimGuardDiffers';

/**
 * What the turn since Justin's last message did (K12), measured by the IO
 * wrapper in ONE forward pass and handed in, so `decideStopCheck` stays pure.
 * `commits` counts Bash tool calls whose command runs `git commit`.
 */
export interface TurnMeasure {
  commits: number;
  minutes: number;
}

export interface StopCheckInputs {
  /** Present only for a subagent's Stop. Its presence is the role discriminant. */
  agentId: string | null;
  /**
   * The spend quota's brake has this session braked in enforce mode
   * (quota-brake-state.ts sessionBraked; home-base-ys9t7.5.4 item 5). Absent
   * means not braked. A braked session must be let stop: its tool calls are
   * denied, so a block here would loop it on denials.
   */
  braked?: boolean;
  /**
   * The chain budget's brake has this session paused in enforce mode
   * (budget-brake-state.ts sessionBudgetPaused; home-base-5pvrz.5). Absent
   * means not paused. Let stop for the same reason as `braked`.
   */
  budgetPaused?: boolean;
  /**
   * When this session last archived a report. Three states on purpose — see
   * `ArchiveProbe`.
   */
  archive: ArchiveProbe;
  /** `componentConfig.thread.enforce`. False is the default and passes always. */
  enforce: boolean;
  /** `last_assistant_message` from the payload, never the transcript. */
  lastAssistantMessage: string | null;
  /**
   * Epoch ms of Justin's last message in this transcript, or null for "could not
   * measure" — which passes. The IO boundary converts an unparseable timestamp
   * to null, and this function re-checks with `Number.isFinite` so a NaN cannot
   * arrive dressed as a measurement.
   */
  lastUserMessageAt: number | null;
  /** Have we already blocked this exact turn? */
  markerExists: boolean;
  /** `workTurns`: a turn at least this long is work. Default 20 (K12). */
  minTurnMinutes?: number;
  /**
   * `componentConfig.thread.enforceMode`. ABSENT means `reportShaped`, which
   * is today's behaviour exactly — so every caller written before K12 keeps
   * it without a change (k0b8n.11).
   */
  mode?: ThreadEnforceMode;
  /** Null when there is no session id to key anything by. */
  sessionId: string | null;
  /**
   * home-base-eoesm.3: this session is in mod mode (componentConfig.thread.
   * reportByMod and the mod's marker), so its final message is Claude's own
   * part and carries no block by design. Absent means false: today's behaviour.
   */
  reportByMod?: boolean;
  /**
   * home-base-eoesm.6 F2: epoch ms of the `at` in this session's
   * `mod-reports/<session id>/pending.json`, which its own `thread status`
   * writes in mod mode, and which the runner mod and `thread mod-report` take
   * as the evidence that this turn gets a report. Null or absent: no
   * pending.json, or one that could not be read.
   */
  modPendingAt?: number | null;
  /** Claude Code's own loop guard: a Stop hook already blocked this turn. */
  stopHookActive: boolean;
  /** `workTurns` only. Null or absent means "not measured", which passes. */
  turn?: TurnMeasure | null;
}

export interface StopCheckDecision {
  action: 'block' | 'pass';
  /** The one line Claude is shown. Null on every pass. */
  reason: string | null;
  why: StopCheckWhy;
}

/** The one line a blocked turn is shown, in both channels. */
export const STOP_CHECK_BLOCK_REASON = `This report was not recorded; run ${SDK_RUN} thread prepare then thread report --file and paste its output.`;

/**
 * The block line for a `workTurns` refusal (K12): it names WHY this turn
 * counts as work, then gives the same instruction as the report-shaped block.
 */
export function workTurnBlockReason(
  why: 'workTurnCommitted' | 'workTurnLong',
  turn: TurnMeasure,
): string {
  const did =
    why === 'workTurnCommitted'
      ? 'committed work'
      : `ran ${Math.floor(turn.minutes)} minutes`;
  return `This turn ${did} and no report was recorded; run ${SDK_RUN} thread prepare then thread report --file and paste its output.`;
}

/**
 * home-base-eoesm.6 F2, pure: pending.json was written at or after this
 * turn's start (Justin's last typed message), so the mod makes this turn's
 * report. Missing or not a number: false.
 */
export function modPendingThisTurn(
  pendingAt: null | number | undefined,
  turnStartedMs: number,
): boolean {
  if (pendingAt == null || !Number.isFinite(pendingAt)) return false;
  return pendingAt >= turnStartedMs;
}

/**
 * The whole decision, as a pure function. No filesystem, no clock, no env.
 *
 * ORDER IS LOAD-BEARING. `enforce` is tested first so that the knob being off is
 * a guarantee rather than a likelihood — no later branch can reach a block past
 * it. The subagent test is second for the same reason (a player must never be
 * held at its own Stop; it has no thread of its own to record). The two loop
 * guards come next, before any measurement, because a second block on one turn
 * is worse than every problem this hook exists to fix.
 */
export function decideStopCheck(inputs: StopCheckInputs): StopCheckDecision {
  const pass = (why: StopCheckWhy): StopCheckDecision => ({
    action: 'pass',
    reason: null,
    why,
  });

  if (!inputs.enforce) return pass('knobOff');
  if (inputs.agentId != null && inputs.agentId !== '') return pass('subagent');
  if (inputs.braked === true) return pass('quotaBraked');
  if (inputs.budgetPaused === true) return pass('budgetPaused');
  if (inputs.stopHookActive) return pass('stopHookActive');
  if (inputs.markerExists) return pass('markerPresent');
  // K12: in `reportShaped` (the default, and an absent mode) a non-report
  // passes HERE, exactly as before. Only `workTurns` looks past it.
  const reportShaped = looksLikeStatusReport(inputs.lastAssistantMessage);
  if (!reportShaped && inputs.mode !== 'workTurns') return pass('notAReport');
  if (inputs.sessionId == null || inputs.sessionId === '')
    return pass('noSessionId');

  const lastUserMessageAt = inputs.lastUserMessageAt;
  if (lastUserMessageAt == null || !Number.isFinite(lastUserMessageAt))
    return pass('lastUserMessageUnknown');

  // home-base-eoesm.3, .6 F2: in mod mode the mod shows the report after the
  // turn, so a final message with no block is what the session was told to
  // write. But only a turn whose own `thread status` run wrote pending.json
  // gets that report; without it, today's checks below decide.
  if (
    !reportShaped &&
    inputs.reportByMod === true &&
    modPendingThisTurn(inputs.modPendingAt, lastUserMessageAt)
  ) {
    return pass('reportByMod');
  }

  if (inputs.archive.kind === 'unknown') return pass('archiveUnknown');
  if (
    inputs.archive.kind === 'newest' &&
    inputs.archive.at >= lastUserMessageAt
  ) {
    return pass('archiveNewer');
  }

  if (reportShaped) {
    return {
      action: 'block',
      reason: STOP_CHECK_BLOCK_REASON,
      why: 'notRecorded',
    };
  }

  // `workTurns`, a plain-prose yield, no report since his last message: did
  // this turn do real work? Unmeasured passes (rule 7 — never block on a
  // guess), and so does a NaN dressed as a measurement.
  const turn = inputs.turn ?? null;
  if (
    turn == null ||
    !Number.isFinite(turn.commits) ||
    !Number.isFinite(turn.minutes)
  ) {
    return pass('turnUnknown');
  }
  const minTurnMinutes =
    inputs.minTurnMinutes ?? THREAD_DEFAULT_ENFORCE_MIN_TURN_MINUTES;
  const why: 'workTurnCommitted' | 'workTurnLong' | null =
    turn.commits > 0
      ? 'workTurnCommitted'
      : turn.minutes >= minTurnMinutes
        ? 'workTurnLong'
        : null;
  if (why == null) return pass('lightTurn');
  return {action: 'block', reason: workTurnBlockReason(why, turn), why};
}

/** One human-readable line per branch, for `--explain` and the debug log. */
export function describeStopCheck(decision: StopCheckDecision): string {
  switch (decision.why) {
    case 'knobOff':
      return 'pass: componentConfig.thread.enforce is off';
    case 'quotaBraked':
      return 'pass: the spend quota has this session braked (enforce); a block would loop it on denials';
    case 'budgetPaused':
      return 'pass: the chain budget has this session paused (enforce); a block would loop it on denials';
    case 'subagent':
      return 'pass: subagent Stop (agent_id present)';
    case 'stopHookActive':
      return 'pass: stop_hook_active — a Stop hook already blocked this turn';
    case 'markerPresent':
      return 'pass: already blocked this turn (marker present)';
    case 'notAReport':
      return 'pass: the final message is not a status report';
    case 'noSessionId':
      return 'pass: no session_id in the payload';
    case 'lastUserMessageUnknown':
      return 'pass: UNKNOWN — could not read the last user message timestamp';
    case 'archiveUnknown':
      return 'pass: UNKNOWN — could not read this session’s report archive';
    case 'archiveNewer':
      return 'pass: a report was archived after the last user message';
    case 'notRecorded':
      return 'BLOCK: a report was written but none was archived for this turn';
    case 'turnUnknown':
      return 'pass: UNKNOWN — could not measure what this turn did (workTurns)';
    case 'lightTurn':
      return 'pass: no commit and a short turn (workTurns)';
    case 'workTurnCommitted':
      return 'BLOCK: this turn committed work and no report was recorded (workTurns)';
    case 'workTurnLong':
      return 'BLOCK: this turn ran long and no report was recorded (workTurns)';
    case 'reportByMod':
      return "pass: the session is in mod mode and this turn's thread status wrote pending.json, so the status-report mod shows the report (workTurns)";
    case 'unreadablePayload':
      return 'pass: the hook payload was missing or was not JSON';
    case 'markerWriteFailed':
      return 'pass: the loop guard could not be written, so a block was withheld';
    case 'internalFailure':
      return 'pass: the check threw';
    case 'trimGuardNoBlock':
      return 'pass: the final message has no status block (trimGuard)';
    case 'trimGuardMatchLatest':
      return 'pass: the block matches the newest one thread status printed (trimGuard)';
    case 'trimGuardMatchEarlier':
      return 'pass: the block matches an earlier one thread status printed (trimGuard)';
    case 'trimGuardNoSaved':
      return 'pass: this session has no saved block to compare with (trimGuard)';
    case 'trimGuardUnknown':
      return 'pass: UNKNOWN — could not read this session’s saved blocks (trimGuard)';
    case 'trimGuardDiffers':
      return 'BLOCK: the block differs from what thread status printed (trimGuard)';
  }
}

// ---------------------------------------------------------------------------
// The IO wrapper
// ---------------------------------------------------------------------------

/** The Stop payload, as much of it as this hook reads. */
interface StopHookInput {
  agent_id?: string | null;
  cwd?: string;
  last_assistant_message?: string | null;
  prompt_id?: string | null;
  session_id?: string | null;
  stop_hook_active?: boolean;
  transcript_path?: string | null;
}

/** Epoch ms of an ISO timestamp, or null when it is absent or unparseable. */
export function epochMs(iso: string | null | undefined): number | null {
  if (iso == null || iso === '') return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface StopCheckRunResult {
  decision: StopCheckDecision;
  /** Wall time of the whole run, ms. Printed by `--explain` (AC: under 500). */
  elapsedMs: number;
  exitCode: number;
}

/**
 * A Bash command that RUNS `git commit` — `git commit -m …`, `cd x && git
 * commit`, `git -C dir commit` — but not `git commit-tree` or `git log --grep
 * commit` (K12). A quoted `"git commit"` inside an echo also matches; that
 * false positive blocks one turn at most, which is the cheap direction.
 */
export const GIT_COMMIT_COMMAND =
  /\bgit\s+(?:-[Cc]\s+\S+\s+|--?[\w-]+(?:=\S+)?\s+)*commit(?![\w-])/;

/** How many `git commit`s one assistant record's Bash tool calls run. */
function commitsIn(record: {message?: {content?: unknown}}): number {
  const content = record.message?.content;
  if (!Array.isArray(content)) return 0;
  let commits = 0;
  for (const block of content) {
    if (block == null || typeof block !== 'object') continue;
    const typed = block as {input?: unknown; name?: unknown; type?: unknown};
    if (typed.type !== 'tool_use' || typed.name !== 'Bash') continue;
    const command =
      typed.input != null && typeof typed.input === 'object'
        ? (typed.input as {command?: unknown}).command
        : null;
    if (typeof command === 'string' && GIT_COMMIT_COMMAND.test(command))
      commits += 1;
  }
  return commits;
}

/**
 * Justin's last TYPED message AND what the turn since it did, in ONE forward
 * pass (K12). This is stop-check's ONLY measurement of "his last message":
 * `reportShaped` and `workTurns` both read `at` from here, so the two modes
 * cannot disagree on when a turn began (home-base-k0b8n.21).
 *
 * RULE (a), k0b8n.21: a message he QUEUED while Claude worked (a
 * `queued_command` attachment, `queuedPromptText`) does NOT start a new turn.
 * It joins the turn already running, which began at his last typed message —
 * a user record that `substantiveUserText` keeps — and runs to the Stop. So
 * attachments are deliberately not read here: a queued message neither moves
 * `at` nor resets the commit count. The report's facts are a different
 * question and DO count the queued message (`extractTranscriptMessages`,
 * D-18B); only this turn boundary ignores it. Before k0b8n.21, reportShaped
 * read the facts' timestamp instead, so a report archived before a later
 * queued message was refused as "not recorded".
 *
 * The transcript lags the in-memory turn by at most the final message, which
 * carries no tool call, so the commit count is complete.
 */
export function measureTurnInTranscript(
  path: string,
  nowMs: number,
): {at: number | null; turn: TurnMeasure | null} {
  let at: number | null = null;
  let seen = false;
  let commits = 0;
  forEachTranscriptLine(path, (line) => {
    if (line.trim() === '') return;
    let record: {
      isSidechain?: unknown;
      message?: {content?: unknown};
      timestamp?: unknown;
      type?: unknown;
    };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      return;
    }
    if (record.isSidechain === true) return;
    if (record.type === 'user') {
      if (
        substantiveUserText(
          record as Parameters<typeof substantiveUserText>[0],
        ) == null
      )
        return;
      seen = true;
      at = epochMs(
        typeof record.timestamp === 'string' ? record.timestamp : null,
      );
      commits = 0;
      return;
    }
    if (record.type === 'assistant') commits += commitsIn(record);
  });
  if (!seen || at == null) return {at: null, turn: null};
  return {at, turn: {commits, minutes: (nowMs - at) / 60_000}};
}

/**
 * Both modes' measurement (K12, k0b8n.21): find the transcript, then ONE pass
 * of `measureTurnInTranscript` for his last typed message and the turn since.
 *
 * Prefers the payload's `transcript_path` and falls back to the by-session-id
 * search, which is what `facts.ts` exists for — a transcript follows its session
 * into a worktree, so the path in the payload is the cheap answer and the search
 * is the correct one.
 *
 * Every failure is `{at: null, turn: null}` with the reason: UNKNOWN, which
 * the caller passes on.
 */
function measureTurn(
  sessionId: string,
  transcriptPath: string | null,
  env: EnvLike,
  nowMs: number,
): {at: number | null; error: string | null; turn: TurnMeasure | null} {
  let path = transcriptPath;
  if (path == null || path === '') {
    const lookup = findTranscript(sessionId, env);
    if (lookup.status !== 'found') {
      return {
        at: null,
        error:
          lookup.status === 'failed'
            ? lookup.error
            : `no transcript for ${sessionId} under ${lookup.searched}`,
        turn: null,
      };
    }
    path = lookup.path;
  }
  try {
    const measured = measureTurnInTranscript(path, nowMs);
    return {
      ...measured,
      error: measured.at == null ? `no user message in ${path}` : null,
    };
  } catch (error) {
    return {
      at: null,
      error: `read ${path}: ${error instanceof Error ? error.message : String(error)}`,
      turn: null,
    };
  }
}

// ---------------------------------------------------------------------------
// The decision log (K12)
// ---------------------------------------------------------------------------

/** What one run knew when it decided; null = never measured on that path. */
interface DecisionLogContext {
  cwd: string | null;
  mode: ThreadEnforceMode | null;
  sessionId: string | null;
  /**
   * Only a trim guard run adds keys (home-base-7761p.23 D9), so with the knob off
   * the log line is what it always was. Null: nothing to add. The one other key
   * is `reportShown` (home-base-sg9q9.11 F1), added only when a report was
   * marked shown or the marking failed.
   */
  trimGuard: Record<string, number> | null;
  turnCommits: number | null;
  turnMinutes: number | null;
}

/**
 * home-base-sg9q9.11 F1: mark the reports this final message showed Justin,
 * so only a report he saw becomes the next one's last report. Before every
 * knob, because the markers and one-line questions need it with the trim
 * guard off too. Never in a subagent: its final message goes to the session
 * that dispatched it, not to Justin. The common Stop (no block in the reply)
 * reads nothing. Returns what the log line records, or null for nothing.
 */
function markShownReports(input: {
  agentId: string | null;
  env: EnvLike;
  explain: boolean;
  lastAssistantMessage: string | null;
  nowMs: number;
  sessionId: string | null;
}): string | null {
  const {agentId, lastAssistantMessage, sessionId} = input;
  if (agentId != null && agentId !== '') return null;
  if (sessionId == null || sessionId === '' || lastAssistantMessage == null) {
    return null;
  }
  const outcome = markReportsShown({
    env: input.env,
    now: new Date(input.nowMs),
    reply: lastAssistantMessage,
    sessionId,
  });
  if (outcome.kind === 'noBlock') return null;
  if (outcome.kind === 'failed') {
    if (input.explain) {
      console.error(
        `[thread stop-check] could not mark the report shown at ${outcome.path}: ${outcome.error}`,
      );
    }
    return `failed: ${outcome.error}`;
  }
  // Logged only when something was written, so a Stop that marks nothing
  // keeps the log line it always had (home-base-7761p.23 D9).
  return outcome.kind === 'marked' ? `marked ${outcome.marked.length}` : null;
}

/** One line per run, passes included. FAILS SOFT: returns the error, never throws. */
export function appendStopCheckLog(
  env: EnvLike,
  line: Record<string, unknown>,
): string | null {
  const path = stopCheckLogPath(env);
  try {
    mkdirSync(dirname(path), {recursive: true});
    appendFileSync(path, `${JSON.stringify(line)}\n`);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** `thread stop-check --stats`: counts by action and why over the log. */
export function renderStopCheckStats(
  text: string,
  path: string,
  color: boolean,
): string {
  const counts = new Map<string, Map<string, number>>();
  let total = 0;
  let malformed = 0;
  let first: string | null = null;
  let last: string | null = null;
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue;
    let entry: {action?: unknown; at?: unknown; why?: unknown};
    try {
      entry = JSON.parse(raw) as typeof entry;
    } catch {
      malformed += 1;
      continue;
    }
    if (typeof entry.action !== 'string' || typeof entry.why !== 'string') {
      malformed += 1;
      continue;
    }
    total += 1;
    if (typeof entry.at === 'string') {
      if (first == null || entry.at < first) first = entry.at;
      if (last == null || entry.at > last) last = entry.at;
    }
    const byWhy = counts.get(entry.action) ?? new Map<string, number>();
    byWhy.set(entry.why, (byWhy.get(entry.why) ?? 0) + 1);
    counts.set(entry.action, byWhy);
  }
  const blocks: string[] = [
    sectionHeader('STOP-CHECK DECISIONS', {color, emoji: '🛑'}),
    `${pad(BODY_COLUMN)}${total} decisions logged · ${first ?? '?'} → ${last ?? '?'}\n${pad(BODY_COLUMN)}${paint(path, ['dim'], color)}`,
  ];
  for (const action of ['block', 'pass']) {
    const byWhy = counts.get(action);
    const n =
      byWhy == null ? 0 : [...byWhy.values()].reduce((a, b) => a + b, 0);
    const head = `${pad(BODY_COLUMN)}${paint(`${action} ${n}`, action === 'block' && n > 0 ? ['bold', 'red'] : ['bold'], color)}`;
    const rows = [...(byWhy ?? new Map<string, number>()).entries()]
      .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
      .map(
        ([why, count]) =>
          `${pad(DETAIL_COLUMN)}${padEndWidth(why, 24)}${count}`,
      );
    blocks.push([head, ...rows].join('\n'));
  }
  if (malformed > 0) {
    blocks.push(
      `${pad(BODY_COLUMN)}${paint(`${malformed} line(s) were not decision lines and were skipped`, ['yellow'], color)}`,
    );
  }
  return `${spacedList(blocks)}\n`;
}

/** ALWAYS resolves. 0 = printed (an absent log is a measured "none yet"), 1 = unreadable. */
export function runStopCheckStats(args: {env?: EnvLike} = {}): number {
  const env = args.env ?? process.env;
  const path = stopCheckLogPath(env);
  const {color} = outputStyle(process.stdout, env);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code =
      error != null && typeof error === 'object' && 'code' in error
        ? String((error as {code: unknown}).code)
        : '';
    if (code === 'ENOENT') {
      console.log(
        `${spacedList([
          sectionHeader('STOP-CHECK DECISIONS', {color, emoji: '🛑'}),
          `${pad(BODY_COLUMN)}none logged yet — there is no log at ${paint(path, ['dim'], color)}`,
        ])}\n`,
      );
      return 0;
    }
    console.error(
      `thread stop-check --stats: could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  process.stdout.write(renderStopCheckStats(text, path, color));
  return 0;
}

/**
 * Run the hook. ALWAYS resolves; never throws.
 *
 * Returns 0 with nothing on stdout on every pass. Returns 2 on a block, with the
 * reason on stderr and the JSON decision on stdout — see the file header for why
 * both.
 */
export function runThreadStopCheck(args?: {
  env?: EnvLike;
  explain?: boolean;
  /** The clock for the turn length and the log line. Tests pin it. */
  now?: Date;
  stdin?: string;
}): StopCheckRunResult {
  const started = Date.now();
  const env = args?.env ?? process.env;
  const explain = args?.explain === true;
  const nowMs = args?.now?.getTime() ?? started;
  const logged: DecisionLogContext = {
    cwd: null,
    mode: null,
    sessionId: null,
    trimGuard: null,
    turnCommits: null,
    turnMinutes: null,
  };
  /** F1: what markShownReports did, for the log line; null adds nothing. */
  let reportShown: string | null = null;

  const finish = (
    decision: StopCheckDecision,
    exitCode: number,
  ): StopCheckRunResult => {
    const elapsedMs = Date.now() - started;
    // K12: EVERY decision is logged, passes included. Fail soft — the
    // decision was made before this line and nothing here can change it.
    const logError = appendStopCheckLog(env, {
      action: decision.action,
      at: new Date(nowMs).toISOString(),
      cwd: logged.cwd,
      mode: logged.mode,
      sessionId: logged.sessionId,
      turnCommits: logged.turnCommits,
      turnMinutes: logged.turnMinutes,
      why: decision.why,
      ...logged.trimGuard,
      ...(reportShown == null ? {} : {reportShown}),
    });
    if (explain && logError != null) {
      console.error(`[thread stop-check] decision NOT logged: ${logError}`);
    }
    if (explain) {
      console.error(`[thread stop-check] ${describeStopCheck(decision)}`);
      console.error(`[thread stop-check] ${elapsedMs}ms`);
    }
    return {decision, elapsedMs, exitCode};
  };

  let input: StopHookInput = {};
  try {
    const raw = args?.stdin ?? readFileSync(0, 'utf8');
    input = raw.trim() === '' ? {} : (JSON.parse(raw) as StopHookInput);
  } catch {
    // An unreadable or malformed payload is not evidence of anything. Pass.
    return finish({action: 'pass', reason: null, why: 'unreadablePayload'}, 0);
  }

  try {
    const sessionId = input.session_id ?? null;
    const agentId = input.agent_id ?? null;
    const stopHookActive = input.stop_hook_active === true;
    const lastAssistantMessage = input.last_assistant_message ?? null;
    logged.sessionId = sessionId;
    logged.cwd = input.cwd ?? null;

    // home-base-sg9q9.11 F1: before the knobs, and it never decides anything.
    reportShown = markShownReports({
      agentId,
      env,
      explain,
      lastAssistantMessage,
      nowMs,
      sessionId,
    });

    // The knob and the subagent test come before ANY filesystem work, so the
    // overwhelmingly common Stop — knob off, or a player finishing — costs one
    // config read and nothing else.
    const config = resolveThreadConfig({cwd: input.cwd, env});
    const enforce = config.enforce;
    const mode = config.enforceMode;
    const minTurnMinutes = config.enforceMinTurnMinutes;
    const trimGuard = config.trimGuard;
    logged.mode = mode;
    // The quota brake's cached decision: one small file read, and only where
    // a knob that can block is on (decideStopCheck tests enforce first anyway;
    // the trim guard reads it for itself, home-base-7761p.23 D7).
    const braked =
      (enforce || trimGuard) && sessionId != null && sessionId !== ''
        ? sessionBraked(sessionId, env)
        : false;
    // The chain budget's brake (home-base-5pvrz.5): the same rule, its own
    // cached decision, one small file read.
    const budgetPaused =
      (enforce || trimGuard) && sessionId != null && sessionId !== ''
        ? sessionBudgetPaused(sessionId, env)
        : false;
    // home-base-eoesm.3: mod mode, read only where `workTurns` could block a
    // final message with no block (the knob, then the marker). F8: the same
    // rule thread status uses; a Stop hook runs before its turn's
    // turn_duration is written, so the transcript's two newest are the
    // previous turn's end and the one before it, as in thread status.
    const reportByMod =
      enforce &&
      mode === 'workTurns' &&
      config.reportByMod &&
      sessionId != null &&
      sessionId !== '' &&
      reportByModMode({
        env,
        knob: true,
        sessionId,
        turnEnds: () => {
          let path = input.transcript_path ?? null;
          if (path == null || path === '') {
            const lookup = findTranscript(sessionId, env);
            if (lookup.status !== 'found') {
              return {
                kind: 'failed',
                reason:
                  lookup.status === 'failed'
                    ? lookup.error
                    : `no transcript for ${sessionId} under ${lookup.searched}`,
              };
            }
            path = lookup.path;
          }
          return readTurnEnds(path, {beforeMs: null, count: 2});
        },
      }).on;

    /**
     * The old check decided and did not block (home-base-7761p.23 D7). With the
     * knob off this is `finish(old, 0)`, the same line it always was. With it on
     * the guard decides, and its result is the logged `why` (D9).
     */
    const afterOldCheck = (old: StopCheckDecision): StopCheckRunResult => {
      if (!trimGuard) return finish(old, 0);
      const gate = {
        agentId,
        braked,
        budgetPaused,
        lastAssistantMessage,
        sessionId,
        stopHookActive,
      };
      // D7: the guard's own passes come before any reading.
      const early = trimGuardEarlyPass(gate);
      if (early != null) return finish(early, 0);
      // `trimGuardEarlyPass` returned null, so the session id is there.
      const id = sessionId!;
      const saved = readStatusBlocks(id, env);
      if (explain) {
        if (saved.kind === 'unknown') {
          console.error(`[thread stop-check] saved blocks: ${saved.error}`);
        } else if (saved.kind === 'found' && saved.malformed > 0) {
          console.error(
            `[thread stop-check] saved blocks: skipped ${saved.malformed} malformed line(s)`,
          );
        }
      }
      if (saved.kind === 'found' && saved.malformed > 0) {
        logged.trimGuard = {malformed: saved.malformed};
      }
      const decision = decideTrimGuard({...gate, saved});
      if (decision.action === 'pass') return finish(decision, 0);

      // A difference was found. Only now is the transcript worth reading, and
      // only without a `prompt_id`. The same key as the old check, so one turn
      // gets at most one block from both (D7). No key means nothing could stop a
      // repeat, so it passes rather than blocks.
      const promptId = input.prompt_id ?? null;
      const key =
        promptId != null && promptId !== ''
          ? promptId
          : String(
              measureTurn(id, input.transcript_path ?? null, env, nowMs).at ??
                '',
            );
      if (key === '') {
        return finish(
          {action: 'pass', reason: null, why: 'lastUserMessageUnknown'},
          0,
        );
      }
      if (stopMarkExists(id, key, env)) {
        return finish({action: 'pass', reason: null, why: 'markerPresent'}, 0);
      }
      const mark = writeStopMark(id, key, env);
      if (!mark.ok) {
        console.error(
          `[thread stop-check] not blocking: could not write the loop guard at ${mark.path} (${mark.error})`,
        );
        return finish(
          {action: 'pass', reason: null, why: 'markerWriteFailed'},
          0,
        );
      }
      logged.trimGuard = {
        ...logged.trimGuard,
        added: decision.added ?? 0,
        missing: decision.missing ?? 0,
      };
      const reason = decision.reason ?? '';
      console.log(JSON.stringify(stopBlockJson(reason)));
      console.error(reason);
      return finish(decision, 2);
    };

    const cheap = decideStopCheck({
      agentId,
      archive: {error: 'not measured yet', kind: 'unknown'},
      braked,
      budgetPaused,
      enforce,
      lastAssistantMessage,
      lastUserMessageAt: null,
      markerExists: false,
      minTurnMinutes,
      mode,
      reportByMod,
      sessionId,
      stopHookActive,
    });
    // Fed a deliberately unmeasured archive and no timestamp, `decideStopCheck`
    // can only return one of its pre-measurement branches or the sentinel
    // `lastUserMessageUnknown`, which is the one that means "keep going" — the
    // marker and archive branches sit behind it. So the sentinel is the ONLY
    // thing that falls through, and any branch added ahead of it later
    // short-circuits here automatically instead of being forgotten.
    if (cheap.why !== 'lastUserMessageUnknown') return afterOldCheck(cheap);

    // Past here the text IS a report, the knob is on, and we have a session id.
    const id = sessionId!;
    const turnKey = input.prompt_id ?? null;

    // ONE measurement of his last typed message for both modes (k0b8n.21).
    // reportShaped decides on that timestamp alone, so its turn stays
    // unmeasured: `decideStopCheck` never reads it there, and its decision log
    // line keeps `turnCommits: null` as before.
    const measuredTurn = measureTurn(
      id,
      input.transcript_path ?? null,
      env,
      nowMs,
    );
    const measured =
      mode === 'workTurns' ? measuredTurn : {...measuredTurn, turn: null};
    logged.turnCommits = measured.turn?.commits ?? null;
    logged.turnMinutes =
      measured.turn == null
        ? null
        : Math.round(measured.turn.minutes * 10) / 10;
    const archive = newestArchivedReportAt(id, env);
    // home-base-eoesm.6 F2: this turn's evidence of a mod report, read only in
    // mod mode. Unreadable is no evidence: today's checks decide, and
    // `--explain` says why.
    const modPending = reportByMod ? readModPending(id, env) : null;
    const modPendingAt =
      modPending?.kind === 'found' ? epochMs(modPending.at) : null;

    // The turn's identity: `prompt_id` when Claude Code supplies it (it is the
    // turn's own id), else the last user message timestamp, which changes for
    // exactly the same reason. Both absent is unreachable — a null timestamp
    // passes below before the marker is ever needed.
    const key = turnKey ?? String(measured.at ?? '');
    const markerExists = key === '' ? false : stopMarkExists(id, key, env);

    const decision = decideStopCheck({
      agentId,
      archive,
      braked,
      budgetPaused,
      enforce,
      lastAssistantMessage,
      lastUserMessageAt: measured.at,
      markerExists,
      minTurnMinutes,
      mode,
      modPendingAt,
      reportByMod,
      sessionId,
      stopHookActive,
      turn: measured.turn,
    });

    if (explain) {
      if (measured.error != null) {
        console.error(`[thread stop-check] transcript: ${measured.error}`);
      }
      if (modPending?.kind === 'failed') {
        console.error(
          `[thread stop-check] mod mode: pending.json: ${modPending.reason}`,
        );
      }
      if (archive.kind === 'unknown') {
        console.error(`[thread stop-check] archive: ${archive.error}`);
      }
    }

    if (decision.action === 'pass') return afterOldCheck(decision);

    // A block is only allowed once we can PROVE we will not repeat it. The
    // marker is written first; if it cannot be written we pass instead, because
    // a session wedged in a block loop is a far worse outcome than a report that
    // went unrecorded.
    const mark = writeStopMark(id, key, env);
    if (!mark.ok) {
      console.error(
        `[thread stop-check] not blocking: could not write the loop guard at ${mark.path} (${mark.error})`,
      );
      return finish(
        {action: 'pass', reason: null, why: 'markerWriteFailed'},
        0,
      );
    }

    const reason = decision.reason ?? STOP_CHECK_BLOCK_REASON;
    // Built by the shared helper, which mirrors the reason into systemMessage
    // (home-base-39co9.4 M3) — the same JSON this printed before.
    console.log(JSON.stringify(stopBlockJson(reason)));
    console.error(reason);
    return finish(decision, 2);
  } catch (error) {
    // Nothing this hook can fail at is worth holding a session for.
    console.error(
      `[thread stop-check] unexpected failure, nothing blocked: ${error instanceof Error ? error.message : String(error)}`,
    );
    return finish({action: 'pass', reason: null, why: 'internalFailure'}, 0);
  }
}
