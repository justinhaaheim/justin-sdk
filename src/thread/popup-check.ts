/**
 * `thread popup-check` — the PreToolUse hook on AskUserQuestion, the tool that
 * opens a question as a pop-up in the session's own tab (home-base-8etk4.4;
 * decisions H1 to H8 are that bead's design field).
 *
 * WHY. `thread ask` is where questions reach Justin's inbox and where a
 * needless one is refused. A pop-up goes past both: the session stops in its
 * tab, and nothing outside the tab says so.
 *
 * CAN A HOOK REFUSE IT (H1)? The hooks reference
 * (https://code.claude.com/docs/en/hooks, read 2026-12-21) lists
 * AskUserQuestion among the tools PreToolUse matches, says that `"deny"`
 * "prevents the tool call" with its reason "shown to Claude", and that "A hook
 * that blocks by exiting 2 routes the same way as `"deny"`: Claude sees the
 * stderr message as the denial reason". Only an ALLOW is special for this tool.
 * This hook exits 2, like `thread guard`.
 *
 * WHAT ONE RUN DOES, by componentConfig.thread.popupCheck.mode
 * (popup-check-knob.ts):
 *  - `off`, the default: nothing.
 *  - `permission`: a pop-up in which EVERY question only asks permission to
 *    merge, push, publish or leave a worktree is sent back with the words
 *    `thread ask` uses. The matcher is the same one, permissionAskedFor, and
 *    judges the question's text as a P0, since a pop-up stops its session.
 *  - `inbox`: as `permission`, and any other pop-up is sent back with one
 *    `thread ask` command per question, its text, options and context filled
 *    in, and the priority left for the session to choose.
 *
 * LET THROUGH IN EVERY MODE (H4): plan mode, a subagent's call, and a repo
 * without session beads, where `thread ask` files nothing. In `inbox` mode a
 * pop-up that is NOT a permission question also opens when Justin typed in the
 * session in the last 10 minutes: he is at the tab.
 *
 * FAILS OPEN (H6). Whatever cannot be read, is not understood or throws lets
 * the pop-up open, with exit 1 and one line on stderr, which the dispatcher
 * shows to Justin ("⚠️ … failed (exit 1): …"). So a broken check looks like
 * that line, never like a refusal, and a question is never lost: each refusal
 * holds the whole question, and one too long to send whole opens instead.
 *
 * COST (H7). The dispatcher starts this for AskUserQuestion only, and the
 * matcher, the wording and the transcript reader load after the switch is on.
 */

import type {PopupCheckMode} from './popup-check-knob';

import {readFileSync} from 'fs';

type Env = Record<string, string | undefined>;

export const POPUP_TOOL = 'AskUserQuestion';

/** H4: typed this recently, he is sitting at the tab. */
export const AT_THE_TAB_MS = 10 * 60_000;

/** One question of a pop-up, as the tool's input holds it. */
export interface PopupQuestion {
  header: null | string;
  multiSelect: boolean;
  options: {description: null | string; label: string; preview: boolean}[];
  question: string;
}

/** The parts of the switches and the session this check reads. */
export interface PopupCheckConfig {
  /** `thread ask`'s own check, componentConfig.thread.permissionCheck. */
  askCheckOn: boolean;
  mode: PopupCheckMode;
  sessionBeads: boolean;
  unknown: null | string;
}

/** When Justin last typed in this session, or why that is not known. */
export type TypedReading =
  | {atMs: null | number; kind: 'read'}
  | {kind: 'unknown'; reason: string};

/** Everything the check reads; tests replace each. */
export interface PopupCheckDeps {
  config: (projectRoot: string, env: Env) => Promise<PopupCheckConfig>;
  typed: (input: {
    env: Env;
    sinceMs: number;
    transcriptPath: null | string;
  }) => Promise<TypedReading>;
}

export type PopupCheckDecision =
  /** The pop-up opens because the check could not be done. */
  | {kind: 'notRun'; why: string}
  /** The pop-up opens. */
  | {kind: 'opens'; why: string}
  /** The pop-up is sent back: `text` is what Claude reads. */
  | {kind: 'sentBack'; text: string; why: string};

function text(value: unknown): null | string {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The pop-up's questions, or null when any part of the input is not what the
 * tool documents (one question or more, each with its text, and none or at
 * least two options that each have a label). Null is never "no questions":
 * the caller lets such a pop-up open.
 */
export function parsePopup(toolInput: unknown): null | PopupQuestion[] {
  const raw = record(toolInput)?.questions;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const questions: PopupQuestion[] = [];
  for (const item of raw as unknown[]) {
    const fields = record(item);
    const question = text(fields?.question);
    const given = fields?.options ?? [];
    if (fields == null || question == null || !Array.isArray(given)) {
      return null;
    }
    const options: PopupQuestion['options'] = [];
    for (const entry of given as unknown[]) {
      const option = record(entry);
      const label = text(option?.label);
      if (option == null || label == null) return null;
      options.push({
        description: text(option.description),
        label,
        preview: text(option.preview) != null,
      });
    }
    if (options.length === 1) return null;
    questions.push({
      header: text(fields.header),
      multiSelect: fields.multiSelect === true,
      options,
      question,
    });
  }
  return questions;
}

async function realConfig(
  projectRoot: string,
  env: Env,
): Promise<PopupCheckConfig> {
  // `await import`: thread/config reaches sdk-config and zod.
  const {resolveThreadConfig} = await import('./config');
  const config = resolveThreadConfig({cwd: projectRoot, env});
  return {
    askCheckOn: config.permissionCheck.enabled,
    mode: config.popupCheck.mode,
    sessionBeads: config.sessionBeads,
    unknown: config.popupCheck.unknown,
  };
}

async function realTyped(input: {
  env: Env;
  sinceMs: number;
  transcriptPath: null | string;
}): Promise<TypedReading> {
  if (input.transcriptPath == null) {
    return {kind: 'unknown', reason: 'the payload names no transcript'};
  }
  const {readTypedTail} = await import('./quota-read');
  const {SPAWN_KICKOFF_ENV} = await import('./session-bead');
  const tail = readTypedTail(input.transcriptPath, {
    // A spawned session's first prompt is its kickoff, not Justin's.
    dropFirstPrompt: input.env[SPAWN_KICKOFF_ENV] === '1',
    sinceMs: input.sinceMs,
  });
  return tail.kind === 'failed'
    ? {kind: 'unknown', reason: `${input.transcriptPath}: ${tail.reason}`}
    : {atMs: tail.latestTypedAtMs, kind: 'read'};
}

const REAL_DEPS: PopupCheckDeps = {config: realConfig, typed: realTyped};

async function decide(
  input: {cwd: string; env: Env; now: Date; stdin: string},
  deps: PopupCheckDeps,
): Promise<PopupCheckDecision> {
  const opens = (why: string): PopupCheckDecision => ({kind: 'opens', why});
  const notRun = (why: string): PopupCheckDecision => ({kind: 'notRun', why});
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.stdin);
  } catch {
    parsed = null;
  }
  const payload = record(parsed);
  if (payload == null) return notRun('the hook payload is not a JSON object');
  if (payload.tool_name !== POPUP_TOOL) return opens(`not ${POPUP_TOOL}`);
  if (text(payload.agent_id) != null) return opens('a subagent asked it');
  if (payload.permission_mode === 'plan') return opens('plan mode');

  const projectRoot =
    text(input.env.CLAUDE_PROJECT_DIR) ?? text(payload.cwd) ?? input.cwd;
  const config = await deps.config(projectRoot, input.env);
  if (config.unknown != null) return notRun(config.unknown);
  if (config.mode === 'off') {
    return opens('componentConfig.thread.popupCheck.mode is off here');
  }
  if (!config.sessionBeads) return opens('no session beads in this repo');

  const questions = parsePopup(payload.tool_input);
  if (questions == null) {
    return notRun(
      `the ${POPUP_TOOL} input is not in the form this check reads`,
    );
  }
  const {popupRefusal} = await import('./popup-refusal');
  const {askCheckOn} = config;
  // A needless permission question goes back in both modes, whether or not he
  // is at the tab: `inbox` is never weaker than `permission` (H4).
  let refusal = popupRefusal({askCheckOn, inbox: false, questions});
  if (refusal == null && config.mode === 'inbox') {
    const sinceMs = input.now.getTime() - AT_THE_TAB_MS;
    const typed = await deps.typed({
      env: input.env,
      sinceMs,
      transcriptPath: text(payload.transcript_path),
    });
    if (typed.kind === 'unknown') {
      return notRun(
        `whether Justin is at the tab is not known (${typed.reason})`,
      );
    }
    if (typed.atMs != null && typed.atMs >= sinceMs) {
      return opens('Justin typed here in the last 10 minutes');
    }
    refusal = popupRefusal({askCheckOn, inbox: true, questions});
  }
  if (refusal == null) return opens('it asks more than a needless permission');
  const {CLAUDE_CODE_HOOK_TEXT_CAP} = await import('../hook-output');
  if (refusal.text.length > CLAUDE_CODE_HOOK_TEXT_CAP) {
    return notRun(
      `the questions are too long to send back whole (${refusal.text.length} characters, limit ${CLAUDE_CODE_HOOK_TEXT_CAP})`,
    );
  }
  return {kind: 'sentBack', ...refusal};
}

/** One run. Never throws: a failure of its own lets the pop-up open (H6). */
export async function popupCheck(
  input: {cwd?: string; env?: Env; now?: Date; stdin: string},
  deps: Partial<PopupCheckDeps> = {},
): Promise<PopupCheckDecision> {
  try {
    return await decide(
      {
        cwd: input.cwd ?? process.cwd(),
        env: input.env ?? process.env,
        now: input.now ?? new Date(),
        stdin: input.stdin,
      },
      {...REAL_DEPS, ...deps},
    );
  } catch (error) {
    return {
      kind: 'notRun',
      why: error instanceof Error ? error.message : String(error),
    };
  }
}

/** What the hook prints and exits with. */
export async function runThreadPopupCheckHook(
  args: {explain?: boolean} = {},
): Promise<number> {
  let stdin = '';
  try {
    stdin = readFileSync(0, 'utf8');
  } catch {
    stdin = '';
  }
  const decision = await popupCheck({stdin});
  const why = decision.why.replace(/\s+/g, ' ');
  switch (decision.kind) {
    case 'opens':
      if (args.explain === true) {
        process.stderr.write(`thread popup-check: the pop-up opens: ${why}\n`);
      }
      return 0;
    case 'notRun':
      process.stderr.write(
        `the check of this pop-up did not run, so it opens: ${why}\n`,
      );
      return 1;
    case 'sentBack': {
      // What Claude is told is Justin's to see (hook-output.ts): one line, as
      // the full text is a page of commands meant for Claude.
      const {emitHookOutput} = await import('../hook-output');
      emitHookOutput({
        event: 'PreToolUse',
        forClaude: '',
        forJustin: `↩️ Pop-up sent back to Claude: ${why}. Off switch: componentConfig.thread.popupCheck.mode.`,
      });
      process.stderr.write(`${decision.text}\n`);
      return 2;
    }
  }
}
