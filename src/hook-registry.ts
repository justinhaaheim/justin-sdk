/**
 * hook-registry — every hook handler the SDK installs, by event, in one table
 * (home-base-rtsx1.1).
 *
 * Two modes read it. In per-handler mode (today's default) `install` writes one
 * `.claude/settings.json` entry per handler. In dispatch mode (`hooks.dispatch`
 * in justin-sdk.config.json, home-base-rtsx1) it writes one entry per EVENT,
 * `dispatchCommand(event)`, and `hook-dispatch.ts` reads this table at runtime
 * to decide which handlers that entry runs.
 *
 * A LEAF on purpose: it imports nothing but `sdk-invocation.ts`. The dispatcher
 * runs on every prompt, every tool batch and every turn end, and the installers
 * that own these commands import `runBaseSetup` and with it most of the setup
 * code. `tests/hook-registry.test.ts` pins every `command` here to the constant
 * its installer writes, so the two cannot drift apart.
 *
 * SessionStart is deliberately absent: its single entry (`session-start`, with
 * the CLAUDE_CODE_REMOTE cloud branch) is written by base-setup in both modes.
 */

import {sdkRun, sdkRunAtProjectRoot} from './sdk-invocation';

/**
 * The events a dispatch-mode repo can carry a `hook <Event>` entry for.
 * PreToolUse joined for the session guard (home-base-mbnjv.5); since the
 * file-access audit log (home-base-n1qy7.15.1, no knob) every enrolled repo
 * carries its entry, matching every tool.
 */
export const DISPATCHED_EVENTS = [
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolBatch',
  'Stop',
  // home-base-13h2s.7 D4: the compaction guidance. Its handlers print PLAIN
  // text, which Claude Code takes as the summary instructions, so the
  // dispatcher joins their stdout instead of merging JSON, and never exits 2
  // (exit 2 blocks a compaction). See hook-dispatch.ts.
  'PreCompact',
] as const;

export type DispatchedEvent = (typeof DISPATCHED_EVENTS)[number];

/** One event a handler runs on, with the matcher its settings entry carries. */
export interface HookHandlerEvent {
  event: DispatchedEvent;
  /**
   * Claude Code's matcher for the entry (a tool-name pattern on PostToolUse),
   * or null for events with no matcher dimension.
   */
  matcher: string | null;
  /**
   * UserPromptSubmit only (home-base-1rxt0.14): the DISPATCHER starts this
   * handler only when the payload's `prompt`, trimmed, is exactly this text.
   * Absent: every prompt. Claude Code has no matcher on UserPromptSubmit ("no
   * matcher support", hooks reference), so a per-handler settings entry cannot
   * carry it: there the handler runs on every prompt and checks the prompt
   * itself. This is what keeps `thread full-report` from costing a process on
   * every other prompt.
   */
  prompt?: string;
}

export interface HookHandler {
  /** The SDK argv after `justin-sdk`, e.g. ['thread', 'capture']. */
  args: readonly string[];
  /** The exact command per-handler mode writes: `bun run justin-sdk <args>`. */
  command: string;
  /** The `-setup` config name of the component that installs it. */
  component: string;
  events: readonly HookHandlerEvent[];
  /** The name used in messages: the args joined, e.g. `thread capture`. */
  id: string;
  /**
   * A config switch that must be on in the repo before install writes this
   * handler's entry, or null when the component alone decides. Read by
   * `hook-knobs.ts`, never here: this file stays a leaf.
   */
  knob: HookHandlerKnob | null;
}

/**
 * The switches a handler can wait on. `thread.handoff.successor` is
 * componentConfig.thread.handoff.successor (epic home-base-mbnjv D10): the
 * session guard is written only where sessions may start successors.
 * `thread.quota.mode` is componentConfig.thread.quota.mode (request
 * home-base-ys9t7.5 D5): ON means any mode but `off`, so the brake is written
 * wherever it observes or enforces. `thread.fullReportCommand` is
 * componentConfig.thread.fullReportCommand (home-base-1rxt0.14).
 * `thread.draftsScanHook` is componentConfig.thread.draftsScanHook
 * (home-base-fmf1n D7). `thread.handoff.compact` is
 * componentConfig.thread.handoff.compact (home-base-13h2s.7 D1, D4).
 * `thread.budget.mode` is componentConfig.thread.budget.mode
 * (home-base-5pvrz.4): ON means any mode but `off`. `thread.popupCheck.mode`
 * is componentConfig.thread.popupCheck.mode (home-base-8etk4.4), the same way.
 */
export type HookHandlerKnob =
  | 'thread.budget.mode'
  | 'thread.draftsScanHook'
  | 'thread.fullReportCommand'
  | 'thread.handoff.compact'
  | 'thread.handoff.successor'
  | 'thread.popupCheck.mode'
  | 'thread.quota.mode';

/**
 * The prompt `thread full-report` answers (home-base-1rxt0.14). Here, in the
 * leaf, because the dispatcher's prompt filter and the handler must agree.
 */
export const FULL_REPORT_PROMPT = '/full-report';

function handler(
  component: string,
  args: readonly string[],
  events: readonly HookHandlerEvent[],
  knob: HookHandlerKnob | null = null,
): HookHandler {
  const id = args.join(' ');
  return {args, command: sdkRun(id), component, events, id, knob};
}

const NO_MATCHER = null;

/**
 * Every handler, in the order its output appears in a merged dispatch. Within
 * an event this is also the order today's installers append their entries, so
 * a merged message reads in the familiar order.
 */
export const HOOK_HANDLERS: readonly HookHandler[] = [
  handler(
    'base-setup',
    ['repo-state', '--hook'],
    [{event: 'UserPromptSubmit', matcher: NO_MATCHER}],
  ),
  handler(
    'time-check-setup',
    ['time-check'],
    [{event: 'UserPromptSubmit', matcher: NO_MATCHER}],
  ),
  handler(
    'usage-check-setup',
    ['usage-check'],
    [
      {event: 'UserPromptSubmit', matcher: NO_MATCHER},
      {event: 'PostToolBatch', matcher: NO_MATCHER},
    ],
  ),
  handler(
    'thread-hooks-setup',
    ['thread', 'capture'],
    [
      {event: 'UserPromptSubmit', matcher: NO_MATCHER},
      {event: 'Stop', matcher: NO_MATCHER},
    ],
  ),
  handler(
    'thread-hooks-setup',
    ['thread', 'stop-check'],
    [{event: 'Stop', matcher: NO_MATCHER}],
  ),
  handler(
    'thread-hooks-setup',
    ['thread', 'nudge'],
    [{event: 'PostToolUse', matcher: 'Bash'}],
  ),
  // The session guard (home-base-mbnjv.5, epic C8): refuses raw cmux / claude
  // calls and a subagent's thread handoff. Only where successor is on.
  handler(
    'thread-hooks-setup',
    ['thread', 'guard'],
    [{event: 'PreToolUse', matcher: 'Bash'}],
    'thread.handoff.successor',
  ),
  // The spend quota's brake (home-base-ys9t7.5 D6): EVERY tool, so its null
  // matcher widens the PreToolUse dispatcher entry from Bash to every tool
  // (dispatchMatcher; install rewrites the entry in place). Only where
  // componentConfig.thread.quota.mode is not off.
  handler(
    'thread-hooks-setup',
    ['thread', 'brake'],
    [{event: 'PreToolUse', matcher: NO_MATCHER}],
    'thread.quota.mode',
  ),
  // The chain budget (home-base-5pvrz.4, epic B4 and B7): the heads-ups on
  // PostToolBatch and the brake on PreToolUse, EVERY tool (its null matcher
  // keeps the PreToolUse dispatcher entry at every tool). Only where
  // componentConfig.thread.budget.mode is not off; the handler reads the mode
  // itself and returns after that one read when it is off.
  handler(
    'thread-hooks-setup',
    ['thread', 'budget', 'hook'],
    [
      {event: 'PreToolUse', matcher: NO_MATCHER},
      {event: 'PostToolBatch', matcher: NO_MATCHER},
    ],
    'thread.budget.mode',
  ),
  // /full-report (home-base-1rxt0.14): blocks that exact prompt with the full
  // status report as the reason shown to Justin. The dispatcher starts it only
  // for that prompt; install writes a per-handler entry only where
  // componentConfig.thread.fullReportCommand is on.
  handler(
    'thread-hooks-setup',
    ['thread', 'full-report'],
    [
      {
        event: 'UserPromptSubmit',
        matcher: NO_MATCHER,
        prompt: FULL_REPORT_PROMPT,
      },
    ],
    'thread.fullReportCommand',
  ),
  // The hourly unsent-drafts scan (home-base-fmf1n D1): the first hook of each
  // wall-clock hour, in a session inside cmux, starts `thread drafts scan`
  // detached. The dispatcher runs it wherever the component is; the handler
  // reads componentConfig.thread.draftsScanHook itself and does nothing off.
  handler(
    'thread-hooks-setup',
    ['thread', 'drafts', 'hook'],
    [
      {event: 'UserPromptSubmit', matcher: NO_MATCHER},
      {event: 'Stop', matcher: NO_MATCHER},
    ],
    'thread.draftsScanHook',
  ),
  // The compaction guidance (home-base-13h2s.7 D4): PreCompact, no matcher, so
  // the entry fires for both `manual` (/compact) and `auto` ("`*`, `""`, or
  // omitted: Match all", hooks reference, read 2026-11-30). Only where
  // componentConfig.thread.handoff.compact is on; the handler also reads the
  // knob and the session's role itself and prints nothing out of scope.
  handler(
    'thread-hooks-setup',
    ['thread', 'compact-guidance', '--hook'],
    [{event: 'PreCompact', matcher: NO_MATCHER}],
    'thread.handoff.compact',
  ),
  // The pop-up check (home-base-8etk4.4): PreToolUse, AskUserQuestion only, so
  // no other tool call starts it. The dispatcher entry matches every tool
  // already (file-audit below), so no settings.json changes. The dispatcher
  // runs it wherever the component is; the handler reads
  // componentConfig.thread.popupCheck.mode itself and does nothing off.
  handler(
    'thread-hooks-setup',
    ['thread', 'popup-check'],
    [{event: 'PreToolUse', matcher: 'AskUserQuestion'}],
    'thread.popupCheck.mode',
  ),
  // The file-access audit log (home-base-n1qy7.15.1): EVERY tool, so its null
  // matcher widens the PreToolUse dispatcher entry to every tool in every
  // enrolled repo (dispatchMatcher). base-setup's, so every repo gets it. No
  // knob here (D8): the entry is always written, and the handler reads
  // componentConfig["file-audit"].enabled itself at run time.
  handler(
    'base-setup',
    ['file-audit', 'hook'],
    [{event: 'PreToolUse', matcher: NO_MATCHER}],
  ),
  // Quiet mode's session notice (home-base-9uobg D3, D17): every prompt and
  // tool batch in every enrolled repo, so base-setup's. No knob here (D25):
  // the entry is always written, and the handler reads
  // componentConfig.quiet.sessionNotice itself at run time.
  handler(
    'base-setup',
    ['quiet', 'hook'],
    [
      {event: 'UserPromptSubmit', matcher: NO_MATCHER},
      {event: 'PostToolBatch', matcher: NO_MATCHER},
    ],
  ),
  // READ FIRST on every mayor prompt (home-base-5igc3.113.6, D11 of
  // home-base-5igc3.113): runs the command componentConfig["prompt-context"]
  // names (home-base only), in a mayor session, once the user switch
  // `everyMayorMessage` in ~/.config/project-state/config.json is true. Off
  // (the default), it reads that one file and prints nothing.
  handler(
    'base-setup',
    ['prompt-context', 'hook'],
    [{event: 'UserPromptSubmit', matcher: NO_MATCHER}],
  ),
];

export function isDispatchedEvent(event: string): event is DispatchedEvent {
  return (DISPATCHED_EVENTS as readonly string[]).includes(event);
}

/**
 * The settings.json command a dispatch-mode repo runs for one event:
 * `bun run --cwd "${CLAUDE_PROJECT_DIR:-.}" justin-sdk hook <Event>`. It resolves
 * the SDK from the session's project root, not from whatever checkout the
 * session is working in (home-base-rtsx1.6; why in sdk-invocation.ts).
 *
 * This exact string is the entry's IDENTITY: install writes it, remove and
 * doctor find it by exact match.
 */
export function dispatchCommand(event: DispatchedEvent): string {
  return sdkRunAtProjectRoot(`hook ${event}`);
}

/**
 * The RETIRED dispatcher spelling, `bun run justin-sdk hook <Event>`
 * (home-base-rtsx1.6). It resolved the SDK from the session's current
 * directory, so in a checkout whose SDK predates `hook` every handler on the
 * event was lost.
 *
 * Still recognised everywhere the current spelling is: install rewrites it in
 * place, the installers' dispatch-off path takes it back, hasDispatchEntry
 * accepts it, and doctor names it stale. It contains no handler id, so nothing
 * else flags it — without this, install would append the new entry beside it
 * and every handler would run twice, silently.
 */
export function retiredDispatchCommand(event: DispatchedEvent): string {
  return sdkRun(`hook ${event}`);
}

/** Is `command` this event's dispatcher entry, in either spelling? */
export function isDispatchCommand(
  event: DispatchedEvent,
  command: string,
): boolean {
  return (
    command === dispatchCommand(event) ||
    command === retiredDispatchCommand(event)
  );
}

/**
 * The matcher a dispatch entry for this event carries: the handlers' matchers
 * joined with `|`, or null when none of them has one. Today that is `Bash` on
 * PostToolUse and null everywhere else.
 *
 * Returns null too when the handlers DISAGREE in kind (one with a matcher, one
 * without): the entry must then match every tool, and the dispatcher's own
 * per-handler matcher check (`handlerMatches`) does the narrowing.
 */
export function dispatchMatcher(
  event: DispatchedEvent,
  handlers: readonly HookHandler[] = HOOK_HANDLERS,
): string | null {
  const matchers = handlers.flatMap((h) =>
    h.events.filter((e) => e.event === event).map((e) => e.matcher),
  );
  if (matchers.length === 0 || matchers.includes(null)) return null;
  return [...new Set(matchers)].join('|');
}

/**
 * Does a Claude Code matcher accept this tool name? Matchers are anchored
 * regular expressions over the tool name ("Bash", "Edit|Write"). A null
 * matcher accepts everything. A missing tool name never satisfies a non-null
 * matcher: an unreadable payload must not widen a handler to every tool.
 */
export function matcherAccepts(
  matcher: string | null,
  toolName: string | null,
): boolean {
  if (matcher == null) return true;
  if (toolName == null) return false;
  try {
    return new RegExp(`^(?:${matcher})$`).test(toolName);
  } catch {
    return false;
  }
}

/**
 * Does a handler's prompt filter accept this prompt? No filter accepts every
 * prompt. A missing prompt never satisfies a filter, like a missing tool name
 * never satisfies a matcher.
 */
export function promptAccepts(
  filter: string | undefined,
  prompt: string | null,
): boolean {
  if (filter == null) return true;
  return prompt?.trim() === filter;
}

/**
 * The handlers one dispatch runs: registered for `event`, owned by a component
 * the repo has, accepting the tool when the event has a matcher, and accepting
 * the prompt when the handler has a prompt filter.
 */
export function selectHandlers(args: {
  components: readonly string[];
  event: DispatchedEvent;
  handlers?: readonly HookHandler[];
  /** The payload's `prompt`, or null when it has none (every event but UserPromptSubmit). */
  prompt?: string | null;
  toolName: string | null;
}): HookHandler[] {
  const handlers = args.handlers ?? HOOK_HANDLERS;
  const prompt = args.prompt ?? null;
  return handlers.filter(
    (h) =>
      args.components.includes(h.component) &&
      h.events.some(
        (e) =>
          e.event === args.event &&
          matcherAccepts(e.matcher, args.toolName) &&
          promptAccepts(e.prompt, prompt),
      ),
  );
}
