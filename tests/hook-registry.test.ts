/**
 * hook-registry (home-base-rtsx1.1): the table the dispatcher reads must say
 * exactly what the per-handler installers write, and its dispatcher commands
 * must never be mistaken for a handler by the installers' loose matching.
 */

import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'fs';
import {join} from 'path';

import {
  FILE_AUDIT_HOOK_COMMAND,
  FILE_AUDIT_HOOK_EVENT,
  PROMPT_CONTEXT_HOOK_COMMAND,
  QUIET_HOOK_COMMAND,
  QUIET_HOOK_EVENTS,
  REPO_STATE_HOOK_COMMAND,
} from '../src/base-setup';
import {
  dispatchCommand,
  DISPATCHED_EVENTS,
  dispatchMatcher,
  FULL_REPORT_PROMPT,
  HOOK_HANDLERS,
  isDispatchCommand,
  matcherAccepts,
  promptAccepts,
  retiredDispatchCommand,
  selectHandlers,
} from '../src/hook-registry';
import {invokesSdk, isSdkEmittedCommand} from '../src/sdk-invocation';
import {
  THREAD_BRAKE_HOOK_COMMAND,
  THREAD_BRAKE_HOOK_EVENT,
  THREAD_BUDGET_HOOK_COMMAND,
  THREAD_BUDGET_HOOK_EVENTS,
  THREAD_CAPTURE_HOOK_COMMAND,
  THREAD_CAPTURE_HOOK_EVENTS,
  THREAD_COMPACT_GUIDANCE_HOOK_COMMAND,
  THREAD_COMPACT_GUIDANCE_HOOK_EVENT,
  THREAD_DRAFTS_HOOK_COMMAND,
  THREAD_DRAFTS_HOOK_EVENTS,
  THREAD_FULL_REPORT_HOOK_COMMAND,
  THREAD_FULL_REPORT_HOOK_EVENT,
  THREAD_GUARD_HOOK_COMMAND,
  THREAD_GUARD_HOOK_EVENT,
  THREAD_GUARD_HOOK_MATCHER,
  THREAD_NUDGE_HOOK_COMMAND,
  THREAD_NUDGE_HOOK_EVENT,
  THREAD_NUDGE_HOOK_MATCHER,
  THREAD_POPUP_CHECK_HOOK_COMMAND,
  THREAD_POPUP_CHECK_HOOK_EVENT,
  THREAD_POPUP_CHECK_HOOK_MATCHER,
  THREAD_STOP_HOOK_COMMAND,
  THREAD_STOP_HOOK_EVENT,
} from '../src/thread-hooks-setup';
import {TIME_CHECK_HOOK_COMMAND} from '../src/time-check-setup';
import {
  USAGE_CHECK_HOOK_COMMAND,
  USAGE_CHECK_HOOK_EVENTS,
} from '../src/usage-check-setup';

function byId(id: string) {
  const found = HOOK_HANDLERS.find((h) => h.id === id);
  if (found == null) throw new Error(`no handler ${id}`);
  return found;
}

function eventsOf(id: string): string[] {
  return byId(id).events.map((e) => e.event);
}

describe('the registry says what the installers write', () => {
  test('commands, byte for byte', () => {
    expect(byId('repo-state --hook').command).toBe(REPO_STATE_HOOK_COMMAND);
    expect(byId('time-check').command).toBe(TIME_CHECK_HOOK_COMMAND);
    expect(byId('usage-check').command).toBe(USAGE_CHECK_HOOK_COMMAND);
    expect(byId('thread capture').command).toBe(THREAD_CAPTURE_HOOK_COMMAND);
    expect(byId('thread stop-check').command).toBe(THREAD_STOP_HOOK_COMMAND);
    expect(byId('thread nudge').command).toBe(THREAD_NUDGE_HOOK_COMMAND);
    expect(byId('thread guard').command).toBe(THREAD_GUARD_HOOK_COMMAND);
    expect(byId('thread brake').command).toBe(THREAD_BRAKE_HOOK_COMMAND);
    expect(byId('thread budget hook').command).toBe(THREAD_BUDGET_HOOK_COMMAND);
    expect(byId('thread full-report').command).toBe(
      THREAD_FULL_REPORT_HOOK_COMMAND,
    );
    expect(byId('thread drafts hook').command).toBe(THREAD_DRAFTS_HOOK_COMMAND);
    expect(byId('file-audit hook').command).toBe(FILE_AUDIT_HOOK_COMMAND);
    expect(byId('quiet hook').command).toBe(QUIET_HOOK_COMMAND);
    expect(byId('prompt-context hook').command).toBe(
      PROMPT_CONTEXT_HOOK_COMMAND,
    );
  });

  // home-base-9uobg.2 (D3, D25): quiet mode's session notice is base-setup's,
  // on every prompt and tool batch, with no knob (the handler reads its own).
  test('the quiet hook: base-setup, UserPromptSubmit and PostToolBatch, no knob', () => {
    const quiet = byId('quiet hook');
    expect(quiet.component).toBe('base-setup');
    expect(quiet.events).toEqual(
      QUIET_HOOK_EVENTS.map((event) => ({event, matcher: null})),
    );
    expect(quiet.knob).toBeNull();
    expect(
      selectHandlers({
        components: ['base-setup'],
        event: 'PostToolBatch',
        toolName: null,
      }).map((h) => h.id),
    ).toEqual(['quiet hook']);
  });

  // home-base-n1qy7.15.1: the file-access audit log is base-setup's, on
  // PreToolUse for EVERY tool, with no knob (D8: the handler reads its own).
  test('the file-audit hook: base-setup, PreToolUse, every tool, no knob', () => {
    const audit = byId('file-audit hook');
    expect(audit.component).toBe('base-setup');
    expect(audit.events).toEqual([
      {event: FILE_AUDIT_HOOK_EVENT, matcher: null},
    ]);
    expect(audit.knob).toBeNull();
    expect(dispatchMatcher('PreToolUse')).toBeNull();
    expect(
      selectHandlers({
        components: ['base-setup'],
        event: 'PreToolUse',
        toolName: 'mcp__server__tool',
      }).map((h) => h.id),
    ).toEqual(['file-audit hook']);
  });

  test('events and matchers', () => {
    expect(eventsOf('repo-state --hook')).toEqual(['UserPromptSubmit']);
    expect(eventsOf('time-check')).toEqual(['UserPromptSubmit']);
    expect(eventsOf('usage-check')).toEqual([...USAGE_CHECK_HOOK_EVENTS]);
    expect(eventsOf('thread capture')).toEqual([...THREAD_CAPTURE_HOOK_EVENTS]);
    expect(eventsOf('thread stop-check')).toEqual([THREAD_STOP_HOOK_EVENT]);
    expect(byId('thread nudge').events).toEqual([
      {event: THREAD_NUDGE_HOOK_EVENT, matcher: THREAD_NUDGE_HOOK_MATCHER},
    ]);
    // The session guard (home-base-mbnjv.5): PreToolUse [Bash], knob-gated.
    expect(byId('thread guard').events).toEqual([
      {event: THREAD_GUARD_HOOK_EVENT, matcher: THREAD_GUARD_HOOK_MATCHER},
    ]);
    expect(byId('thread guard').knob).toBe('thread.handoff.successor');
    // The quota brake (home-base-ys9t7.5 D6): PreToolUse, EVERY tool, gated
    // on componentConfig.thread.quota.mode.
    expect(byId('thread brake').events).toEqual([
      {event: THREAD_BRAKE_HOOK_EVENT, matcher: null},
    ]);
    expect(byId('thread brake').knob).toBe('thread.quota.mode');
    // The chain budget (home-base-5pvrz.4): the brake on PreToolUse and the
    // heads-ups on PostToolBatch, EVERY tool, gated on the budget mode.
    expect(byId('thread budget hook').events).toEqual(
      THREAD_BUDGET_HOOK_EVENTS.map((event) => ({event, matcher: null})),
    );
    expect(byId('thread budget hook').knob).toBe('thread.budget.mode');
    // /full-report (home-base-1rxt0.14): UserPromptSubmit, started by the
    // dispatcher only for that exact prompt, gated on its own knob.
    expect(byId('thread full-report').events).toEqual([
      {
        event: THREAD_FULL_REPORT_HOOK_EVENT,
        matcher: null,
        prompt: FULL_REPORT_PROMPT,
      },
    ]);
    expect(byId('thread full-report').knob).toBe('thread.fullReportCommand');
    expect(FULL_REPORT_PROMPT).toBe('/full-report');
    // The hourly drafts scan (home-base-fmf1n D1): UserPromptSubmit and Stop,
    // gated on its own knob, which the handler also reads itself.
    expect(eventsOf('thread drafts hook')).toEqual([
      ...THREAD_DRAFTS_HOOK_EVENTS,
    ]);
    expect(byId('thread drafts hook').knob).toBe('thread.draftsScanHook');
    expect(
      HOOK_HANDLERS.filter((h) => h.knob != null).map((h) => h.id),
    ).toEqual([
      'thread guard',
      'thread brake',
      'thread budget hook',
      'thread full-report',
      'thread drafts hook',
      'thread compact-guidance --hook',
      'thread popup-check',
    ]);
    // The pop-up check (home-base-8etk4.4 H7): AskUserQuestion only, so no
    // other tool starts it, and the PreToolUse entry on disk stays as it is.
    expect(byId('thread popup-check').events).toEqual([
      {
        event: THREAD_POPUP_CHECK_HOOK_EVENT,
        matcher: THREAD_POPUP_CHECK_HOOK_MATCHER,
      },
    ]);
    expect(byId('thread popup-check').knob).toBe('thread.popupCheck.mode');
    expect(byId('thread popup-check').command).toBe(
      THREAD_POPUP_CHECK_HOOK_COMMAND,
    );
    const starts = (toolName: string) =>
      selectHandlers({
        components: ['base-setup', 'thread-hooks-setup'],
        event: 'PreToolUse',
        toolName,
      }).some((h) => h.id === 'thread popup-check');
    expect([starts('AskUserQuestion'), starts('Bash')]).toEqual([true, false]);
    expect(dispatchMatcher('PreToolUse')).toBeNull();
    // The compaction guidance (home-base-13h2s.7 D4): PreCompact, no matcher
    // (manual and auto), gated on its own knob, pinned to the installer.
    expect(byId('thread compact-guidance --hook').events).toEqual([
      {event: THREAD_COMPACT_GUIDANCE_HOOK_EVENT, matcher: null},
    ]);
    expect(byId('thread compact-guidance --hook').knob).toBe(
      'thread.handoff.compact',
    );
    expect(byId('thread compact-guidance --hook').command).toBe(
      THREAD_COMPACT_GUIDANCE_HOOK_COMMAND,
    );
    expect(dispatchMatcher('PreCompact')).toBeNull();
  });

  test('only thread full-report has a prompt filter', () => {
    expect(
      HOOK_HANDLERS.filter((h) => h.events.some((e) => e.prompt != null)).map(
        (h) => h.id,
      ),
    ).toEqual(['thread full-report']);
  });

  test('every handler is on a dispatched event', () => {
    for (const handler of HOOK_HANDLERS) {
      for (const {event} of handler.events) {
        expect(DISPATCHED_EVENTS as readonly string[]).toContain(event);
      }
    }
  });
});

describe('dispatcher entries', () => {
  /**
   * The installers find "their" hook by invokesSdk + the handler subcommand as
   * a SUBSTRING (upsertHookCommand), and rewrite any `bun run justin-sdk …`
   * match. A dispatcher command containing one of these would be taken for
   * that handler and rewritten into it (home-base-rtsx1.2 finding 1).
   */
  const HANDLER_SUBCOMMANDS = [
    'time-check',
    'usage-check',
    'thread capture',
    'thread stop-check',
    'thread nudge',
    'repo-state',
    'thread start',
    'setup-env',
    'session-start',
    'file-audit hook',
    'quiet hook',
  ];

  test('no dispatcher command contains a handler subcommand, in either spelling', () => {
    for (const event of DISPATCHED_EVENTS) {
      for (const command of [
        dispatchCommand(event),
        retiredDispatchCommand(event),
      ]) {
        expect(invokesSdk(command)).toBe(true);
        for (const subcommand of HANDLER_SUBCOMMANDS) {
          expect(command.includes(subcommand)).toBe(false);
        }
      }
    }
  });

  /**
   * home-base-rtsx1.6: the entry resolves the SDK from the session's project
   * root, so a session working in a checkout whose SDK predates `hook` still
   * runs this one. The exact string is the entry's identity everywhere.
   */
  test('the dispatcher entry is pinned to the project root, and SDK-emitted', () => {
    for (const event of DISPATCHED_EVENTS) {
      expect(dispatchCommand(event)).toBe(
        `bun run --cwd "\${CLAUDE_PROJECT_DIR:-.}" justin-sdk hook ${event}`,
      );
      expect(isSdkEmittedCommand(dispatchCommand(event))).toBe(true);
      expect(retiredDispatchCommand(event)).toBe(
        `bun run justin-sdk hook ${event}`,
      );
      expect(isDispatchCommand(event, dispatchCommand(event))).toBe(true);
      expect(isDispatchCommand(event, retiredDispatchCommand(event))).toBe(
        true,
      );
      expect(
        isDispatchCommand(event, `${dispatchCommand(event)} && echo mine`),
      ).toBe(false);
    }
    expect(isDispatchCommand('Stop', dispatchCommand('UserPromptSubmit'))).toBe(
      false,
    );
  });

  test('matchers: Bash on PostToolUse, none elsewhere', () => {
    expect(dispatchMatcher('PostToolUse')).toBe('Bash');
    expect(dispatchMatcher('UserPromptSubmit')).toBeNull();
    expect(dispatchMatcher('PostToolBatch')).toBeNull();
    expect(dispatchMatcher('Stop')).toBeNull();
  });

  test('a handler without a matcher widens the entry to every tool', () => {
    const handlers = [
      ...HOOK_HANDLERS,
      {
        ...byId('time-check'),
        events: [{event: 'PostToolUse' as const, matcher: null}],
      },
    ];
    expect(dispatchMatcher('PostToolUse', handlers)).toBeNull();
  });
});

describe('matcherAccepts', () => {
  test('anchored, alternation, null, and a missing tool', () => {
    expect(matcherAccepts('Bash', 'Bash')).toBe(true);
    expect(matcherAccepts('Bash', 'BashOutput')).toBe(false);
    expect(matcherAccepts('Edit|Write', 'Write')).toBe(true);
    expect(matcherAccepts(null, 'Anything')).toBe(true);
    expect(matcherAccepts(null, null)).toBe(true);
    expect(matcherAccepts('Bash', null)).toBe(false);
    expect(matcherAccepts('(', 'Bash')).toBe(false);
  });
});

describe('selectHandlers', () => {
  test('filters by component, event and tool', () => {
    const ids = (
      components: string[],
      event: (typeof DISPATCHED_EVENTS)[number],
      toolName: string | null = null,
    ) => selectHandlers({components, event, toolName}).map((h) => h.id);

    expect(ids(['base-setup'], 'UserPromptSubmit')).toEqual([
      'repo-state --hook',
      'quiet hook',
      // home-base-5igc3.113.6: base-setup's, every prompt; off, one file read.
      'prompt-context hook',
    ]);
    expect(ids(['base-setup', 'thread-hooks-setup'], 'Stop')).toEqual([
      'thread capture',
      'thread stop-check',
      'thread drafts hook',
    ]);
    expect(ids(['thread-hooks-setup'], 'PostToolUse', 'Bash')).toEqual([
      'thread nudge',
    ]);
    expect(ids(['thread-hooks-setup'], 'PostToolUse', 'Edit')).toEqual([]);
  });

  // home-base-1rxt0.14: the prompt filter is what keeps `thread full-report`
  // from costing a process on every prompt.
  test('a prompt filter starts its handler only for that exact prompt, trimmed', () => {
    const ids = (prompt: string | null) =>
      selectHandlers({
        components: ['thread-hooks-setup'],
        event: 'UserPromptSubmit',
        prompt,
        toolName: null,
      }).map((h) => h.id);

    const every = ['thread capture', 'thread drafts hook'];
    expect(ids('/full-report')).toEqual([
      'thread capture',
      'thread full-report',
      'thread drafts hook',
    ]);
    expect(ids('  /full-report\n')).toEqual([
      'thread capture',
      'thread full-report',
      'thread drafts hook',
    ]);
    expect(ids('hello')).toEqual(every);
    expect(ids('/full-report please')).toEqual(every);
    expect(ids('/full-reports')).toEqual(every);
    expect(ids(null)).toEqual(every);
  });

  test('promptAccepts: no filter takes every prompt; a filter needs a prompt', () => {
    expect(promptAccepts(undefined, null)).toBe(true);
    expect(promptAccepts(undefined, 'anything')).toBe(true);
    expect(promptAccepts('/full-report', null)).toBe(false);
    expect(promptAccepts('/full-report', '/full-report')).toBe(true);
  });
});

test('hook-registry stays a leaf: it imports only sdk-invocation', () => {
  const source = readFileSync(
    join(import.meta.dir, '..', 'src', 'hook-registry.ts'),
    'utf8',
  );
  const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map(
    (match) => match[1],
  );
  expect(imports).toEqual(['./sdk-invocation']);
});
