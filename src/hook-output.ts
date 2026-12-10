/**
 * hook-output — the ONE place the SDK builds a Claude Code hook's JSON output
 * (home-base-39co9.4, decision M3).
 *
 * Justin, 2026-10-05: "For the things injected to claude code, as a general rule
 * I want all of those things to MIRROR what is being injected to me via a system
 * message. [...] It is really helpful and important for me to be able to see
 * what messages cc is getting -- especially from our own tooling like this."
 *
 * So no hook builds `hookSpecificOutput.additionalContext`, or a Stop
 * `decision: "block"` with its `reason`, by hand. It hands this module two
 * things — what CLAUDE should read, and what only JUSTIN should read — and this
 * module puts a mirror of the Claude-bound text into `systemMessage` every
 * time. `tests/hook-output.test.ts` walks every SDK source file and fails when
 * anything outside this file spells either field as an object key, so the
 * mirror cannot be skipped by a hook written later.
 *
 * THE TWO CHANNELS, per https://code.claude.com/docs/en/hooks (read 2026-10-05):
 *  - `systemMessage` — "Warning message shown to the user." Universal: every
 *    event accepts it, though some events discard it (Notification, PreCompact,
 *    SessionEnd…; none of the events the SDK hooks).
 *  - `hookSpecificOutput.additionalContext` — "Claude Code wraps the string in a
 *    system reminder and inserts it into the conversation at the point where the
 *    hook fired. Claude reads the reminder on the next model request, but it
 *    doesn't appear as a chat message in the interface." Accepted by
 *    SessionStart, UserPromptSubmit, PostToolUse, PostToolBatch, Stop and
 *    SubagentStop.
 *  - Both are capped: "A hook's `additionalContext`, `systemMessage`, and
 *    `initialUserMessage` strings, and its plain stdout, are capped at 10,000
 *    characters" — over it, Claude gets a file path and a 2,000-character
 *    preview instead of the text. The mirror says so when that happens, because
 *    then what Justin reads is NOT what Claude got.
 *
 * MIRROR VERBATIM, UP TO A POINT (M3). A payload of up to MIRROR_MAX_LINES
 * lines is mirrored exactly. A longer one is mirrored as its first
 * MIRROR_MAX_LINES lines plus `(N more lines; print them with <command>)`, so a
 * full rules injection does not bury the terminal, and the reader still knows
 * both that something was cut and how to see it.
 *
 * ANSI IS STRIPPED FROM BOTH HALVES. `additionalContext` always was
 * (home-base-dchjw.9: escapes in a model's context are literal noise that costs
 * tokens). `systemMessage` used to carry only a plain header, so whether Claude
 * Code renders colour codes there was never tested; now that doctor's coloured
 * report goes there, plain text is the choice that cannot print `[32m` at
 * Justin.
 *
 * THE ONE-LINE MIRROR (home-base-jj6lf.4 Part A; epic home-base-jj6lf D2, D6),
 * behind `componentConfig["hook-output"].oneLineMirror`, DEFAULT OFF. Justin,
 * 2026-12-09: "on mobile, it prefaces every system message with user prompt
 * submit says : ... it prefaces every line of every message with that ...
 * just concatenate all the separate lines that are going to a system message
 * into just one line, so that I only hear the user prompt submit once." With
 * the knob on, a `systemMessage` of up to ONE_LINE_MIRROR_MAX_LINES non-empty
 * lines becomes one line, its lines joined by ONE_LINE_MIRROR_SEPARATOR; a
 * longer one keeps its lines. Only Justin's copy changes: `additionalContext`
 * (what Claude reads) is never touched. Off, every output is byte for byte
 * what it was before (tests/hook-output.test.ts pins it). Applied in three
 * places, all in this file: `emitHookOutput` and `stopBlockJson` (a handler's
 * own output), and `mergeHandlerOutputs` (the dispatcher's one output, so the
 * time check and the [thread] line of one prompt land on one line too). The
 * knob is read only when joining would change the message, so a one-line or a
 * long message costs no file read. usage-check reads its own notices back from
 * the joined form too (`noticeCarriesWrapUp` treats the separator as a line
 * break).
 */

import {readFileSync} from 'fs';
import {homedir} from 'os';
import {isAbsolute, join} from 'path';

import {stripAnsi} from './check-runner';
import {writeStdoutSync} from './write-stdout';

/** Mirror at most this many lines of a Claude-bound payload (M3: "about 40"). */
export const MIRROR_MAX_LINES = 40;

/**
 * The one-line mirror joins a message of at most this many non-empty lines
 * (home-base-jj6lf.4). 12 covers every per-prompt and per-batch message the SDK
 * sends (the time check, the [thread] line, a usage notice, the commit nudge,
 * a budget or quiet notice, several of them merged on one event), while the
 * SessionStart block and a long rules or doctor report, which run past it, keep
 * their lines on the Mac, where a dozen facts on one line would be unreadable.
 */
export const ONE_LINE_MIRROR_MAX_LINES = 12;

/**
 * What stands between two joined lines. usage-check imports it: its transcript
 * scan reads the separator as the line break it replaced.
 */
export const ONE_LINE_MIRROR_SEPARATOR = ' · ';

/** The key under `componentConfig` that holds `oneLineMirror`. */
export const HOOK_OUTPUT_CONFIG_KEY = 'hook-output';

/** `componentConfig["hook-output"].oneLineMirror` when no file sets it (D2: off). */
export const ONE_LINE_MIRROR_DEFAULT = false;

/**
 * `on` or `off` forces the one-line mirror for one process and its children,
 * over both config files. The SDK's test preload sets `off`, so no test's
 * expected output depends on the knob in Justin's real config files.
 */
export const ONE_LINE_MIRROR_ENV = 'JUSTIN_SDK_ONE_LINE_MIRROR';

type KnobEnv = Readonly<Record<string, string | undefined>>;

/** One file's `componentConfig["hook-output"].oneLineMirror`, or null. */
function oneLineKnobIn(path: string): boolean | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // Absent or unreadable: this file says nothing, and the next layer (or
    // the default, today's output) decides.
    return null;
  }
  const value = (
    (
      (parsed as {componentConfig?: unknown} | null)?.componentConfig as
        | Record<string, unknown>
        | undefined
    )?.[HOOK_OUTPUT_CONFIG_KEY] as {oneLineMirror?: unknown} | undefined
  )?.oneLineMirror;
  return typeof value === 'boolean' ? value : null;
}

/** The user config file: the same join as sdk-config's `userConfigPath`. */
function userConfigPathOf(env: KnobEnv): string {
  const xdg = env.XDG_CONFIG_HOME;
  const home = env.HOME;
  const base =
    xdg != null && xdg !== '' && isAbsolute(xdg)
      ? xdg
      : join(home != null && home !== '' ? home : homedir(), '.config');
  return join(base, 'justin-sdk', 'config.json');
}

/**
 * Is the one-line mirror on here? ONE_LINE_MIRROR_ENV wins when it says `on`
 * or `off`; then a boolean in the repo's justin-sdk.config.json; then one in
 * the user file (`~/.config/justin-sdk/config.json`); then the default, off.
 * Read by hand, never through sdk-config's zod schema: this runs on every hook
 * that prints. Any file that cannot be read leaves today's output.
 */
export function oneLineMirrorEnabled(args: {
  env: KnobEnv;
  projectRoot: null | string;
}): boolean {
  const forced = args.env[ONE_LINE_MIRROR_ENV]?.trim();
  if (forced === 'on') return true;
  if (forced === 'off') return false;
  if (args.projectRoot != null && args.projectRoot !== '') {
    const repo = oneLineKnobIn(
      join(args.projectRoot, 'justin-sdk.config.json'),
    );
    if (repo != null) return repo;
  }
  return oneLineKnobIn(userConfigPathOf(args.env)) ?? ONE_LINE_MIRROR_DEFAULT;
}

/** The knob as this hook process sees it: CLAUDE_PROJECT_DIR, else the cwd. */
function processOneLineMirrorEnabled(): boolean {
  const projectDir = process.env.CLAUDE_PROJECT_DIR;
  return oneLineMirrorEnabled({
    env: process.env,
    projectRoot:
      projectDir != null && projectDir !== '' ? projectDir : process.cwd(),
  });
}

/**
 * `text` as one line, its non-empty lines trimmed and joined by
 * ONE_LINE_MIRROR_SEPARATOR, when it has 2 to ONE_LINE_MIRROR_MAX_LINES of
 * them; otherwise `text` itself, unchanged. Pure.
 */
export function joinMirrorLines(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length < 2 || lines.length > ONE_LINE_MIRROR_MAX_LINES) {
    return text;
  }
  return lines.join(ONE_LINE_MIRROR_SEPARATOR);
}

/** On, off, or "read the knob only if it would matter". */
export type OneLineSetting = (() => boolean) | boolean;

/**
 * The message Justin sees under the one-line mirror setting. The setting is
 * asked only when joining would change the message, so a one-line or a long
 * message never costs the knob's file reads.
 */
export function applyOneLineMirror(
  systemMessage: string,
  setting: OneLineSetting,
): string {
  const joined = joinMirrorLines(systemMessage);
  if (joined === systemMessage) return systemMessage;
  const on = typeof setting === 'function' ? setting() : setting;
  return on ? joined : systemMessage;
}

/** Claude Code's per-field hook text cap, from the hooks reference. */
export const CLAUDE_CODE_HOOK_TEXT_CAP = 10_000;

/** What one hook run wants to say, to whom. */
export interface HookMessage {
  /**
   * The hook event this output answers (`SessionStart`, `UserPromptSubmit`,
   * `PostToolBatch`, …). Required by Claude Code inside `hookSpecificOutput`.
   */
  event: string;
  /**
   * Text injected into CLAUDE's context (`additionalContext`). Always mirrored
   * into `systemMessage`. Empty means the hook injects nothing.
   */
  forClaude: string;
  /**
   * Text only JUSTIN reads (the rest of `systemMessage`). Claude never sees it.
   */
  forJustin?: string;
  /**
   * A command that prints the full Claude-bound text. Named in the mirror when
   * the payload is longer than MIRROR_MAX_LINES; null when there is none, and
   * the mirror then says the rest went to Claude unseen.
   */
  fullTextCommand?: string | null;
  /**
   * Rename the running Claude Code session (`hookSpecificOutput.sessionTitle`,
   * home-base-ej8ag.5 I6). Absent, null or blank: no rename. Claude Code reads
   * it on UserPromptSubmit (JOURNAL 2026-11-06) and, per the mods type
   * declarations, SessionStart.
   */
  sessionTitle?: null | string;
}

/** The JSON object a hook prints. Fields absent when they would be empty. */
export interface HookOutputJson {
  hookSpecificOutput?: {
    additionalContext?: string;
    hookEventName: string;
    sessionTitle?: string;
  };
  systemMessage?: string;
}

/** The JSON a blocking Stop hook prints, with its reason mirrored. */
export interface StopBlockJson {
  decision: 'block';
  reason: string;
  systemMessage: string;
}

function lineCount(text: string): number {
  return text === '' ? 0 : text.split('\n').length;
}

/**
 * Justin's copy of a Claude-bound payload: verbatim up to MIRROR_MAX_LINES
 * lines, then a pointer to the rest. Exported for tests and for anything that
 * needs to show the same cut elsewhere.
 */
export function mirrorForJustin(
  forClaude: string,
  fullTextCommand: string | null = null,
): string {
  // Trailing whitespace only: a final newline is not a line Justin needs shown.
  const body = forClaude.trimEnd();
  if (body === '') return '';
  const lines = body.split('\n');
  const parts: string[] = [];
  if (lines.length <= MIRROR_MAX_LINES) {
    parts.push(body);
  } else {
    const hidden = lines.length - MIRROR_MAX_LINES;
    parts.push(
      lines.slice(0, MIRROR_MAX_LINES).join('\n'),
      fullTextCommand == null
        ? `(${hidden} more lines, sent to Claude and not shown here)`
        : `(${hidden} more lines; print them with \`${fullTextCommand}\`)`,
    );
  }
  if (forClaude.length > CLAUDE_CODE_HOOK_TEXT_CAP) {
    parts.push(
      `⚠️ This is ${forClaude.length} characters, over Claude Code's ${CLAUDE_CODE_HOOK_TEXT_CAP}-character hook cap: Claude receives a file path and a 2,000-character preview instead of the text above.`,
    );
  }
  return parts.join('\n');
}

/**
 * Build the hook's JSON object, or null when there is nothing to say at all.
 *
 * `systemMessage` = the Justin-only text, then the mirror. When both are
 * present a one-line marker separates them, so Justin can tell which part
 * Claude also received; when the whole message IS the mirror, no marker is
 * added and the mirror is the message, byte for byte.
 */
export function hookOutputJson(
  message: HookMessage,
  options: {oneLine?: OneLineSetting} = {},
): HookOutputJson | null {
  // Claude's text is passed through untouched apart from the colour codes:
  // time-check and usage-check find their own earlier output in the transcript
  // by its exact text, so this module must not reformat it.
  const stripped = stripAnsi(message.forClaude);
  const forClaude = stripped.trim() === '' ? '' : stripped;
  const forJustin = stripAnsi(message.forJustin ?? '').trimEnd();
  const mirror = mirrorForJustin(forClaude, message.fullTextCommand ?? null);

  const systemMessage = applyOneLineMirror(
    forJustin !== '' && mirror !== ''
      ? `${forJustin}\n\n↓ also sent to Claude (${lineCount(forClaude.trimEnd())} lines):\n${mirror}`
      : forJustin !== ''
        ? forJustin
        : mirror,
    // Pure unless the caller says otherwise: emitHookOutput reads the knob.
    options.oneLine ?? false,
  );

  const sessionTitle = message.sessionTitle?.trim() ?? '';

  if (forClaude === '' && systemMessage === '' && sessionTitle === '') {
    return null;
  }
  return {
    ...(forClaude !== '' || sessionTitle !== ''
      ? {
          hookSpecificOutput: {
            ...(forClaude !== '' ? {additionalContext: forClaude} : {}),
            hookEventName: message.event,
            ...(sessionTitle !== '' ? {sessionTitle} : {}),
          },
        }
      : {}),
    ...(systemMessage !== '' ? {systemMessage} : {}),
  };
}

/** The hook's stdout: one JSON object and a newline, or '' when silent. */
export function renderHookOutput(
  message: HookMessage,
  options: {oneLine?: OneLineSetting} = {},
): string {
  const json = hookOutputJson(message, options);
  return json == null ? '' : `${JSON.stringify(json)}\n`;
}

/**
 * Print the hook's output to stdout. Prints nothing when there is nothing.
 *
 * Through the helper because injected rule text can pass a pipe's 64 KiB, and a
 * `console.log` that gets cut there is invalid JSON (see write-stdout.ts).
 * Tests read this with tests/capture-stdout.ts.
 *
 * The one-line mirror follows the knob (oneLineMirrorEnabled) unless the
 * caller passes `oneLine`.
 */
export function emitHookOutput(
  message: HookMessage,
  options: {oneLine?: OneLineSetting} = {},
): void {
  const json = hookOutputJson(message, {
    oneLine: options.oneLine ?? processOneLineMirrorEnabled,
  });
  if (json != null) writeStdoutSync(`${JSON.stringify(json)}\n`);
}

/**
 * A blocking Stop decision. The `reason` is what Claude is told; it is mirrored
 * into `systemMessage` under the same rule as everything else, so Justin sees
 * exactly why the turn was taken back. The one-line mirror follows the knob
 * unless the caller passes `oneLine`; `reason` is never joined.
 */
export function stopBlockJson(
  reason: string,
  options: {oneLine?: OneLineSetting} = {},
): StopBlockJson {
  return {
    decision: 'block',
    reason,
    systemMessage: applyOneLineMirror(
      mirrorForJustin(stripAnsi(reason)),
      options.oneLine ?? processOneLineMirrorEnabled,
    ),
  };
}

/** The JSON a blocking UserPromptSubmit hook prints. */
export interface PromptBlockJson {
  decision: 'block';
  reason: string;
}

/**
 * A blocking UserPromptSubmit decision (home-base-1rxt0.14): the prompt never
 * reaches Claude, and `reason` is "Shown to the user when `decision` is
 * `"block"`. Not added to context" (hooks reference, read 2026-11-13). So,
 * unlike a Stop block, nothing here is Claude-bound and there is nothing to
 * mirror: a `systemMessage` copy would print the same text to Justin twice.
 * ANSI is stripped, as everywhere else in this module.
 *
 * The cap: the hooks reference names `additionalContext`, `systemMessage`,
 * `initialUserMessage` and plain stdout as capped at 10,000 characters, and
 * does not name `reason`. Whether `reason` is cut is unmeasured, so a caller
 * with a long reason fits it to CLAUDE_CODE_HOOK_TEXT_CAP itself and says so
 * (thread/full-report-hook.ts).
 */
export function promptBlockJson(reason: string): PromptBlockJson {
  return {decision: 'block', reason: stripAnsi(reason)};
}

// ---------------------------------------------------------------------------
// Merging several handlers into one hook output (home-base-rtsx1.1)
// ---------------------------------------------------------------------------

/** What one handler child process did, as the dispatcher observed it. */
export interface HandlerRunResult {
  /** The exit code, or null when the child never exited on its own. */
  exitCode: number | null;
  id: string;
  /** Why the child could not be started, or null when it started. */
  spawnError: string | null;
  stderr: string;
  stdout: string;
  /** True when the dispatcher stopped it at its time limit. */
  timedOut: boolean;
  timeoutMs: number;
}

/** What the dispatcher prints and exits with. */
export interface MergedHookOutput {
  exitCode: 0 | 2;
  stderr: string;
  /** One JSON object and a newline, or '' when nobody said anything. */
  stdout: string;
}

/** The output keys a handler may print. Anything else is reported, not passed. */
const KNOWN_OUTPUT_KEYS = new Set([
  'continue',
  'decision',
  'hookSpecificOutput',
  'reason',
  'stopReason',
  'suppressOutput',
  'systemMessage',
]);

function firstLine(text: string): string | null {
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part !== '');
  return line ?? null;
}

function parseOneObject(stdout: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return parsed != null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Merge every handler's output into the ONE output Claude Code reads from the
 * `hook <Event>` entry.
 *
 * WHAT IS PRESERVED, AND WHY EACH RULE IS SAFE:
 *  - Each handler's `additionalContext` and `systemMessage` pass through
 *    verbatim, joined by a blank line in handler order. Claude Code already
 *    joins several hooks' contexts ("When several hooks return
 *    additionalContext for the same event, Claude receives all of the values",
 *    hooks reference, read 2026-10-17), and time-check and usage-check find
 *    their own earlier notices in the transcript by exact text, so nothing is
 *    reworded. Nothing is mirrored again: each handler already mirrored itself.
 *  - A `decision: "block"` from any handler blocks; the reasons are joined.
 *  - A handler that EXITS 2 (thread stop-check blocks that way) makes the
 *    dispatcher exit 2 with that handler's stderr, exactly as Claude Code would
 *    have treated the handler on its own. stdout is still printed: "Claude Code
 *    still reads the JSON output fields, but they can't override the block".
 *    stderr then carries ONLY the blocking handlers' text, because on exit 2 it
 *    is what Claude is told.
 *
 * A FAILED HANDLER IS NAMED, NEVER SWALLOWED (critical rule 7), and never costs
 * the others their output: one that did not start, timed out, exited with any
 * code other than 0 or 2, or printed something that is not one JSON object gets
 * a line in `systemMessage` with what happened, and everyone else's output is
 * kept. Exiting non-zero for it instead would make Claude Code discard every
 * other handler's JSON.
 */
export function mergeHandlerOutputs(
  event: string,
  runs: readonly HandlerRunResult[],
  /**
   * The one-line mirror for the merged message (home-base-jj6lf.4). Default
   * off, so this stays pure; the dispatcher passes the knob for its repo.
   */
  options: {oneLine?: OneLineSetting} = {},
): MergedHookOutput {
  const messages: string[] = [];
  const contexts: string[] = [];
  let sessionTitle: null | string = null;
  const blockReasons: string[] = [];
  const stopReasons: string[] = [];
  const failures: string[] = [];
  const blockingStderr: string[] = [];
  const passthroughStderr: string[] = [];
  let stopContinuing = false;
  // Tracked apart from blockingStderr: a handler that exits 2 blocks whether
  // or not it wrote a reason.
  let blocking = false;

  for (const run of runs) {
    if (run.spawnError != null) {
      failures.push(`${run.id} did not start (${run.spawnError})`);
      continue;
    }
    if (run.timedOut) {
      failures.push(
        `${run.id} was stopped after ${run.timeoutMs / 1000} s without finishing`,
      );
      continue;
    }

    const stderr = run.stderr.trimEnd();
    if (run.exitCode !== 0 && run.exitCode !== 2) {
      const detail = firstLine(stderr);
      failures.push(
        `${run.id} failed (exit ${run.exitCode ?? 'unknown'})${detail == null ? '' : `: ${detail}`}`,
      );
      continue;
    }
    if (run.exitCode === 2) {
      blocking = true;
      if (stderr !== '') blockingStderr.push(stderr);
    } else if (stderr !== '') {
      passthroughStderr.push(
        stderr
          .split('\n')
          .map((line) => `[${run.id}] ${line}`)
          .join('\n'),
      );
    }

    if (run.stdout.trim() === '') continue;
    const json = parseOneObject(run.stdout.trim());
    if (json == null) {
      failures.push(`${run.id} printed output that is not one JSON object`);
      continue;
    }

    const unknown = Object.keys(json).filter(
      (key) => !KNOWN_OUTPUT_KEYS.has(key),
    );
    if (unknown.length > 0) {
      failures.push(
        `${run.id} printed output keys the dispatcher does not pass on: ${unknown.join(', ')}`,
      );
    }
    if (typeof json.systemMessage === 'string' && json.systemMessage !== '') {
      messages.push(json.systemMessage);
    }
    const specific = json.hookSpecificOutput as
      | {additionalContext?: unknown; sessionTitle?: unknown}
      | undefined;
    if (
      specific != null &&
      typeof specific.additionalContext === 'string' &&
      specific.additionalContext !== ''
    ) {
      contexts.push(specific.additionalContext);
    }
    // home-base-ej8ag.5 I6: a session name passes through; the last wins.
    if (
      specific != null &&
      typeof specific.sessionTitle === 'string' &&
      specific.sessionTitle.trim() !== ''
    ) {
      sessionTitle = specific.sessionTitle;
    }
    if (json.decision === 'block') {
      blockReasons.push(
        typeof json.reason === 'string' && json.reason !== ''
          ? json.reason
          : `${run.id} blocked without a reason`,
      );
    }
    if (json.continue === false) {
      stopContinuing = true;
      if (typeof json.stopReason === 'string' && json.stopReason !== '') {
        stopReasons.push(json.stopReason);
      }
    }
  }

  const failureLines = failures.map(
    (failure) => `⚠️ justin-sdk hook ${event}: ${failure}`,
  );
  const systemMessage = applyOneLineMirror(
    [...messages, ...failureLines].join('\n\n'),
    options.oneLine ?? false,
  );

  const output: Record<string, unknown> = {};
  if (stopContinuing) {
    output.continue = false;
    if (stopReasons.length > 0) output.stopReason = stopReasons.join('\n\n');
  }
  if (blockReasons.length > 0) {
    output.decision = 'block';
    output.reason = blockReasons.join('\n\n');
  }
  if (contexts.length > 0 || sessionTitle != null) {
    output.hookSpecificOutput = {
      ...(contexts.length > 0
        ? {additionalContext: contexts.join('\n\n')}
        : {}),
      hookEventName: event,
      ...(sessionTitle != null ? {sessionTitle} : {}),
    };
  }
  if (systemMessage !== '') output.systemMessage = systemMessage;

  return {
    exitCode: blocking ? 2 : 0,
    stderr: blocking
      ? blockingStderr.length > 0
        ? `${blockingStderr.join('\n')}\n`
        : ''
      : passthroughStderr.length > 0
        ? `${passthroughStderr.join('\n')}\n`
        : '',
    stdout:
      Object.keys(output).length === 0 ? '' : `${JSON.stringify(output)}\n`,
  };
}
