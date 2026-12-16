/**
 * `componentConfig["usage-check"].shortNotices` (home-base-5igc3.93). Justin,
 * 2026-12-16: the token count notices are "too long by a factor of like 4 …
 * the best option here is something very simple."
 *
 * Off (the default, and any value but `true`) every notice is today's text,
 * byte for byte: the exact strings below are literals on purpose, so a later
 * edit of formatNotice cannot move them and these tests with it. On, every
 * notice is formatShortNotice's text, and it must keep what history shows
 * matters: the marker and the `notice-at=` token where the state scan reads
 * them, "not a limit", no wind-down or handoff before the wind-down notice,
 * "finish the work in progress, then hand off at the next good stopping
 * point", a subagent's number is its own, and "context", never quota.
 *
 * Character counts (session at 400,125, threshold 500,000; player at 111,328,
 * threshold 350,000), long then short:
 *   session FYI, threshold set            240 -> 143 (60%)
 *   session FYI, no threshold             181 -> 100 (55%)
 *   session FYI, threshold unread         248 -> 122 (49%)
 *   player FYI, threshold set             340 -> 171 (50%)
 *   session wind-down, no successor       259 -> 158 (61%)
 *   session wind-down, rule file there    431 -> 203 (47%)
 *   session wind-down, rule file absent   431 -> 262 (61%)
 *   player wind-down                      357 -> 186 (52%)
 * About half, not a quarter: the marker and the token alone are 43 characters
 * of every notice.
 *
 * Negative controls, run by hand on 2026-12-16 with `bun test
 * --timeout=60000 tests/usage-check-short-notices.test.ts` from
 * pkg/justin-sdk, sandbox off (each failed only the tests named, and all
 * passed again once restored):
 *  - NC1, the switch ignored: `shortNoticesOn(layers.config)` replaced by
 *    `true` in runUsageCheck. All 13 "off is today's text" tests failed on
 *    their exact strings, and so did "told in the long form is not told
 *    again" and "a project false wins" (15 of 39).
 *  - NC2, a truthy non-boolean read as on: shortNoticesOn made
 *    `Boolean(config.shortNotices)`. The six "yes" and 1 cases of "off is
 *    today's text" and "shortNoticesOn: only true" failed; false and absent
 *    passed (7 of 39).
 *  - NC3, the short FYI without the token: `token` replaced by '' in the FYI
 *    join of formatShortNotice. "each FYI once …" failed at the 150,000 run:
 *    the 100,000 notice was sent again (Expected "", Received a notice). Six
 *    other tests that check an FYI's text failed too (7 of 39).
 *  - NC4, the short opening not read: SHORT_WRAP_UP_OPENING taken out of
 *    WRAP_UP_OPENINGS. "each FYI once …" failed at the 420,000 run (the
 *    wind-down notice sent a second time), and so did the catch-up, one-line
 *    mirror and openings tests (4 of 39).
 *  - NC5, the rule file not checked: shortWrapUpDirectiveFor returning the
 *    rule directive without asking ruleInstalled. "successor on and no rule
 *    file: the call is spelled out" and the shortWrapUpDirectiveFor test
 *    failed (2 of 39).
 *  - NC6, the layers swapped: the user file's shortNotices read before the
 *    project's in layerUsageCheckConfig. "a project false wins over a user
 *    true" failed (1 of 39).
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {dirname, join} from 'path';

import {ONE_LINE_MIRROR_SEPARATOR} from '../src/hook-output';
import {
  formatNotice,
  formatShortNotice,
  formatThousands,
  HANDOFF_RULE_PATH,
  HANDOFF_WRAP_UP_DIRECTIVE,
  noticeStyleOf,
  type NoticeSubject,
  readTranscriptFacts,
  runUsageCheck,
  SHORT_HANDOFF_CALL_WRAP_UP_DIRECTIVE,
  SHORT_HANDOFF_RULE_WRAP_UP_DIRECTIVE,
  SHORT_WRAP_UP_DIRECTIVE,
  SHORT_WRAP_UP_OPENING,
  shortNoticesOn,
  shortWrapUpDirectiveFor,
  USAGE_CHECK_DEFAULTS,
  type UsageDecision,
  type WindDownThreshold,
  WRAP_UP_DIRECTIVE,
  WRAP_UP_OPENINGS,
} from '../src/usage-check';
import {captureWriteStdout} from './capture-stdout';

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root != null) rmSync(root, {force: true, recursive: true});
  }
});

const AGENT = 'a0123456789abcdef';

interface World {
  env: Record<string, string>;
  root: string;
  /** The session's transcript; grows as the hook runs. */
  transcript: string;
}

function world(options: {
  /** Other componentConfig blocks of the project file (thread, …). */
  componentConfig?: Record<string, unknown>;
  project: Record<string, unknown>;
  /** Write the handoff rule file into the project. */
  rule?: boolean;
  /** The user file's usage-check block, or raw text for an unreadable file. */
  user?: Record<string, unknown> | string;
}): World {
  const root = mkdtempSync(join(tmpdir(), 'short-notices-'));
  roots.push(root);
  writeFileSync(
    join(root, 'justin-sdk.config.json'),
    JSON.stringify({
      componentConfig: {
        ...options.componentConfig,
        'usage-check': options.project,
      },
    }),
  );
  if (options.user != null) {
    mkdirSync(join(root, 'xdg', 'justin-sdk'), {recursive: true});
    writeFileSync(
      join(root, 'xdg', 'justin-sdk', 'config.json'),
      typeof options.user === 'string'
        ? options.user
        : JSON.stringify({componentConfig: {'usage-check': options.user}}),
    );
  }
  if (options.rule === true) {
    mkdirSync(dirname(join(root, HANDOFF_RULE_PATH)), {recursive: true});
    writeFileSync(join(root, HANDOFF_RULE_PATH), '# Handoff\n');
  }
  const transcript = join(root, 'session.jsonl');
  writeFileSync(transcript, '');
  return {
    env: {HOME: root, XDG_CONFIG_HOME: join(root, 'xdg')},
    root,
    transcript,
  };
}

function record(path: string, entry: unknown): void {
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
}

function assistantAt(path: string, tokens: number, sidechain: boolean): void {
  record(path, {
    isSidechain: sidechain,
    message: {
      role: 'assistant',
      usage: {
        cache_creation_input_tokens: 1_000,
        cache_read_input_tokens: tokens - 1_002,
        input_tokens: 2,
        output_tokens: 10,
      },
    },
    type: 'assistant',
  });
}

interface Output {
  hookSpecificOutput?: {additionalContext?: string; hookEventName: string};
  systemMessage?: string;
}

/**
 * Run the hook at `tokens` and record its output the way Claude Code does
 * (both attachment kinds), so the next run reads it back. Returns what the
 * model was given, or null when the hook printed nothing.
 */
function runAt(
  w: World,
  tokens: number,
  options: {agent?: boolean} = {},
): {context: string | null; stdout: string} {
  const agent = options.agent === true;
  const target = agent
    ? join(w.root, 'session', 'subagents', `agent-${AGENT}.jsonl`)
    : w.transcript;
  if (agent) mkdirSync(dirname(target), {recursive: true});
  assistantAt(target, tokens, agent);
  const out: string[] = [];
  const capture = captureWriteStdout((text) => out.push(text));
  try {
    runUsageCheck({
      env: w.env,
      stdin: JSON.stringify({
        cwd: w.root,
        hook_event_name: 'PostToolBatch',
        transcript_path: w.transcript,
        ...(agent ? {agent_id: AGENT, agent_type: 'player'} : {}),
      }),
    });
  } finally {
    capture.mockRestore();
  }
  const stdout = out.join('');
  const json = stdout === '' ? null : (JSON.parse(stdout) as Output);
  const context = json?.hookSpecificOutput?.additionalContext ?? null;
  if (context != null) {
    record(target, {
      attachment: {
        content: [context],
        hookName: 'PostToolBatch',
        type: 'hook_additional_context',
      },
      isSidechain: agent,
      type: 'attachment',
    });
  }
  if (json?.systemMessage != null) {
    record(target, {
      attachment: {
        content: json.systemMessage,
        hookName: 'PostToolBatch',
        type: 'hook_system_message',
      },
      isSidechain: agent,
      type: 'attachment',
    });
  }
  return {context, stdout};
}

const SUCCESSOR_ON = {thread: {handoff: {successor: true}}};
const PLAYER_350K = {roles: {player: {wrapUpAt: 350_000}}};

// ---------------------------------------------------------------------------
// Today's texts, as literals (live transcripts hold these bytes)
// ---------------------------------------------------------------------------

const LONG_FYI_103K =
  '[Automated Usage Check] This session has used 103,000 tokens of context. FYI only, sent every 100,000 tokens. The wind-down notice comes at 400,000 tokens; do not wind down or hand off before it unless explicitly told to. (notice-at=100000)';
const LONG_WIND_DOWN_410K =
  '[Automated Usage Check] This session has used 410,000 tokens of context. (notice-at=400000)\nThis is the wind-down notice. It is not a limit: finish the work in progress, then hand off at the next good stopping point. Follow the handoff/ralph-handoff protocol.';
const LONG_HANDOFF_WIND_DOWN_410K =
  '[Automated Usage Check] This session has used 410,000 tokens of context. (notice-at=400000)\nThis is the wind-down notice. It is not a limit: finish the work in progress, then, at the next good stopping point, hand off as .claude/rules/justin-sdk/handoff.md describes: run `./node_modules/.bin/justin-sdk thread handoff --note "<one line the next session must know>"` bare, from the repository root, with nothing before or after it.';
const LONG_PLAYER_FYI_103K =
  "[Automated Usage Check] This player subagent has used 103,000 tokens of its OWN context, measured from its own transcript — this is your number, not the parent session's. FYI only, sent at preset token counts. The wind-down notice comes at 350,000 tokens; do not wind down or hand off before it unless explicitly told to. (notice-at=100000)";
const LONG_PLAYER_WIND_DOWN_351K =
  "[Automated Usage Check] This player subagent has used 351,000 tokens of its OWN context, measured from its own transcript — this is your number, not the parent session's. (notice-at=350000)\nThis is the wind-down notice. It is not a limit: finish the work in progress, then hand off at the next good stopping point. Follow the handoff/ralph-handoff protocol.";

// ---------------------------------------------------------------------------
// The short texts, as literals
// ---------------------------------------------------------------------------

const SHORT_FYI_103K =
  '[Automated Usage Check] Context: 103k tokens. Not a limit: do not wind down or hand off before the wind-down notice at 400k. (notice-at=100000)';
const SHORT_FYI_NONE_103K =
  '[Automated Usage Check] Context: 103k tokens. FYI, not a limit: no action needed. (notice-at=100000)';
const SHORT_FYI_UNREAD_103K =
  '[Automated Usage Check] Context: 103k tokens. Not a limit: do not wind down or hand off unless told to. (notice-at=100000)';
const SHORT_WIND_DOWN_410K =
  '[Automated Usage Check] Context: 410k tokens. (notice-at=400000)\nWind-down notice: finish the work in progress, then hand off at the next good stopping point.';
const SHORT_RULE_WIND_DOWN_410K =
  '[Automated Usage Check] Context: 410k tokens. (notice-at=400000)\nWind-down notice: finish the work in progress, then hand off at the next good stopping point, as .claude/rules/justin-sdk/handoff.md says.';
const SHORT_CALL_WIND_DOWN_410K =
  '[Automated Usage Check] Context: 410k tokens. (notice-at=400000)\nWind-down notice: finish the work in progress, then hand off at the next good stopping point: run `./node_modules/.bin/justin-sdk thread handoff --note "<one line>"` bare, from the repository root.';
const SHORT_PLAYER_FYI_103K =
  "[Automated Usage Check] Your own context: 103k tokens (not the parent's). Not a limit: do not wind down or hand off before the wind-down notice at 350k. (notice-at=100000)";
const SHORT_PLAYER_WIND_DOWN_351K =
  "[Automated Usage Check] Your own context: 351k tokens (not the parent's). (notice-at=350000)\nWind-down notice: finish the work in progress, then hand off at the next good stopping point.";

describe('off is today’s text, byte for byte', () => {
  // Absent, false, and values that are not `true`: none switches it on.
  const OFF_VALUES: Record<string, unknown>[] = [
    {},
    {shortNotices: false},
    {shortNotices: 'yes'},
    {shortNotices: 1},
  ];

  for (const knob of OFF_VALUES) {
    const label = JSON.stringify(knob);

    test(`${label}: the session FYI, its full output`, () => {
      const w = world({project: {enabled: true, wrapUpAt: 400_000, ...knob}});
      // captureWriteStdout drops the final newline the hook writes.
      expect(runAt(w, 103_000).stdout).toBe(
        JSON.stringify({
          hookSpecificOutput: {
            additionalContext: LONG_FYI_103K,
            hookEventName: 'PostToolBatch',
          },
          systemMessage: LONG_FYI_103K,
        }),
      );
    });

    test(`${label}: the session wind-down, successor off and on`, () => {
      const plain = world({
        project: {enabled: true, wrapUpAt: 400_000, ...knob},
      });
      expect(runAt(plain, 410_000).context).toBe(LONG_WIND_DOWN_410K);

      const successor = world({
        componentConfig: SUCCESSOR_ON,
        project: {enabled: true, wrapUpAt: 400_000, ...knob},
        rule: true,
      });
      expect(runAt(successor, 410_000).context).toBe(
        LONG_HANDOFF_WIND_DOWN_410K,
      );
    });

    test(`${label}: the player FYI and wind-down`, () => {
      const w = world({
        componentConfig: SUCCESSOR_ON,
        project: {enabled: true, ...PLAYER_350K, ...knob},
      });
      expect(runAt(w, 103_000, {agent: true}).context).toBe(
        LONG_PLAYER_FYI_103K,
      );
      expect(runAt(w, 351_000, {agent: true}).context).toBe(
        LONG_PLAYER_WIND_DOWN_351K,
      );
    });
  }

  test('false in the user file is off too', () => {
    const w = world({
      project: {enabled: true, wrapUpAt: 400_000},
      user: {shortNotices: false},
    });
    expect(runAt(w, 103_000).context).toBe(LONG_FYI_103K);
  });

  test('the long constants are unchanged', () => {
    expect(WRAP_UP_DIRECTIVE).toBe(LONG_WIND_DOWN_410K.split('\n')[1] ?? '');
    expect(HANDOFF_WRAP_UP_DIRECTIVE).toBe(
      LONG_HANDOFF_WIND_DOWN_410K.split('\n')[1] ?? '',
    );
    expect(USAGE_CHECK_DEFAULTS.shortNotices).toBe(false);
  });
});

describe('on: the exact short texts', () => {
  const on = {enabled: true, shortNotices: true, wrapUpAt: 400_000};

  test('the session FYI, with its mirror', () => {
    const run = runAt(world({project: on}), 103_000);
    expect(run.stdout).toBe(
      JSON.stringify({
        hookSpecificOutput: {
          additionalContext: SHORT_FYI_103K,
          hookEventName: 'PostToolBatch',
        },
        systemMessage: SHORT_FYI_103K,
      }),
    );
  });

  test('no threshold set: not a limit, no action needed', () => {
    const w = world({project: {...on, wrapUpAt: 0}});
    expect(runAt(w, 103_000).context).toBe(SHORT_FYI_NONE_103K);
  });

  test('the threshold could not be read: not a limit, no wind-down unless told', () => {
    const w = world({
      project: {enabled: true, shortNotices: true, wrapUpAt: null},
      user: '{ not json',
    });
    expect(runAt(w, 103_000).context).toBe(SHORT_FYI_UNREAD_103K);
  });

  test('the session wind-down, successor off', () => {
    expect(runAt(world({project: on}), 410_000).context).toBe(
      SHORT_WIND_DOWN_410K,
    );
  });

  test('successor on and the rule file there: it points to the rule', () => {
    const w = world({componentConfig: SUCCESSOR_ON, project: on, rule: true});
    expect(runAt(w, 410_000).context).toBe(SHORT_RULE_WIND_DOWN_410K);
  });

  test('successor on and no rule file: the call is spelled out', () => {
    const w = world({componentConfig: SUCCESSOR_ON, project: on});
    expect(runAt(w, 410_000).context).toBe(SHORT_CALL_WIND_DOWN_410K);
  });

  test('a player: its own number, and the plain directive whatever the successor knob says', () => {
    const w = world({
      componentConfig: SUCCESSOR_ON,
      project: {enabled: true, shortNotices: true, ...PLAYER_350K},
      rule: true,
    });
    expect(runAt(w, 103_000, {agent: true}).context).toBe(
      SHORT_PLAYER_FYI_103K,
    );
    expect(runAt(w, 351_000, {agent: true}).context).toBe(
      SHORT_PLAYER_WIND_DOWN_351K,
    );
  });
});

describe('on: the state round trip (the marker and token where the scan reads them)', () => {
  test('each FYI once, the wind-down once, the ladder carries on', () => {
    const w = world({
      project: {enabled: true, shortNotices: true, wrapUpAt: 400_000},
    });
    // Not the exact strings (the tests above pin those): this test is about
    // the state read alone, so each step fails on the repeat it guards.
    expect(runAt(w, 103_000).context).toStartWith(
      '[Automated Usage Check] Context: 103k tokens.',
    );
    expect(runAt(w, 150_000).stdout).toBe('');
    expect(runAt(w, 205_000).context).toStartWith(
      '[Automated Usage Check] Context: 205k tokens.',
    );
    expect(runAt(w, 250_000).stdout).toBe('');
    expect(runAt(w, 410_000).context?.split('\n')[1]).toBe(
      SHORT_WRAP_UP_DIRECTIVE,
    );
    // Told once: the short opening reads as "told".
    expect(runAt(w, 420_000).stdout).toBe('');
    // The next rung past the threshold still carries the directive.
    expect(runAt(w, 505_000).context?.split('\n')[1]).toBe(
      SHORT_WRAP_UP_DIRECTIVE,
    );
  });

  test('a session told in the long form is not told again in the short form', () => {
    const w = world({project: {enabled: true, wrapUpAt: 400_000}});
    expect(runAt(w, 410_000).context).toBe(LONG_WIND_DOWN_410K);
    writeFileSync(
      join(w.root, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {
          'usage-check': {enabled: true, shortNotices: true, wrapUpAt: 400_000},
        },
      }),
    );
    expect(runAt(w, 420_000).stdout).toBe('');
  });

  test('a short FYI, then the threshold set: the catch-up wind-down fires once, short', () => {
    const w = world({project: {enabled: true, shortNotices: true}});
    expect(runAt(w, 405_000).context).toContain('FYI, not a limit');
    writeFileSync(
      join(w.root, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {
          'usage-check': {enabled: true, shortNotices: true, wrapUpAt: 400_000},
        },
      }),
    );
    expect(runAt(w, 406_000).context?.split('\n')[1]).toBe(
      SHORT_WRAP_UP_DIRECTIVE,
    );
    expect(runAt(w, 407_000).stdout).toBe('');
  });

  test('the one-line mirror of a short wind-down still reads as told', () => {
    const dir = mkdtempSync(join(tmpdir(), 'short-notices-mirror-'));
    roots.push(dir);
    const path = join(dir, 'session.jsonl');
    const [first, second] = SHORT_WIND_DOWN_410K.split('\n');
    record(path, {
      attachment: {
        content: `${first ?? ''}${ONE_LINE_MIRROR_SEPARATOR}${second ?? ''}`,
        hookEvent: 'PostToolBatch',
        type: 'hook_system_message',
      },
      type: 'attachment',
    });
    assistantAt(path, 420_000, false);
    const facts = readTranscriptFacts({
      lowestSetpoint: 100_000,
      transcriptPath: path,
    });
    expect(facts.lastAnnouncedSetpoint).toBe(400_000);
    expect(facts.lastNoticeHadWrapUp).toBe(true);
  });

  test('the readers keep every opening ever written', () => {
    expect(WRAP_UP_OPENINGS).toEqual([
      'This is the wind-down notice',
      SHORT_WRAP_UP_OPENING,
      'Wrap up your session at the next available opportunity',
    ]);
    for (const directive of [
      SHORT_WRAP_UP_DIRECTIVE,
      SHORT_HANDOFF_RULE_WRAP_UP_DIRECTIVE,
      SHORT_HANDOFF_CALL_WRAP_UP_DIRECTIVE,
    ]) {
      expect(directive).toStartWith(SHORT_WRAP_UP_OPENING);
    }
  });
});

describe('the layers', () => {
  test('true in the user file reaches a repo whose block does not say', () => {
    const w = world({
      project: {enabled: true, wrapUpAt: 400_000},
      user: {shortNotices: true},
    });
    expect(runAt(w, 103_000).context).toBe(SHORT_FYI_103K);
  });

  test('a project false wins over a user true', () => {
    const w = world({
      project: {enabled: true, shortNotices: false, wrapUpAt: 400_000},
      user: {shortNotices: true},
    });
    expect(runAt(w, 103_000).context).toBe(LONG_FYI_103K);
  });

  test('the user file never switches the hook on in a repo without the component', () => {
    const root = mkdtempSync(join(tmpdir(), 'short-notices-off-'));
    roots.push(root);
    writeFileSync(join(root, 'justin-sdk.config.json'), '{}');
    mkdirSync(join(root, 'xdg', 'justin-sdk'), {recursive: true});
    writeFileSync(
      join(root, 'xdg', 'justin-sdk', 'config.json'),
      JSON.stringify({componentConfig: {'usage-check': {shortNotices: true}}}),
    );
    const transcript = join(root, 'session.jsonl');
    writeFileSync(transcript, '');
    const run = runAt(
      {env: {HOME: root, XDG_CONFIG_HOME: join(root, 'xdg')}, root, transcript},
      103_000,
    );
    expect(run.stdout).toBe('');
  });

  test('shortNoticesOn: only true', () => {
    expect(shortNoticesOn({shortNotices: true})).toBe(true);
    for (const value of [false, undefined, 'true', 1, null]) {
      expect(shortNoticesOn({shortNotices: value as boolean})).toBe(false);
    }
  });
});

describe('what the short texts must keep', () => {
  const decision = (wrapUp: boolean, tokens = 400_125): UsageDecision => ({
    contextTokens: tokens,
    reason: 'ascend',
    setpoint: 400_000,
    wrapUp,
  });
  const SUBJECTS: NoticeSubject[] = [
    {scope: 'session'},
    {agentType: 'player', scope: 'subagent'},
    {scope: 'subagent'},
  ];
  const STATES: WindDownThreshold[] = [
    {at: 500_000, kind: 'set'},
    {kind: 'none'},
    {kind: 'unread'},
  ];
  const DIRECTIVES = [
    SHORT_WRAP_UP_DIRECTIVE,
    SHORT_HANDOFF_RULE_WRAP_UP_DIRECTIVE,
    SHORT_HANDOFF_CALL_WRAP_UP_DIRECTIVE,
  ];

  function everyShort(): {notice: string; subject: NoticeSubject}[] {
    const all: {notice: string; subject: NoticeSubject}[] = [];
    for (const subject of SUBJECTS) {
      for (const windDown of STATES) {
        all.push({
          notice: formatShortNotice(
            decision(false),
            subject,
            SHORT_WRAP_UP_DIRECTIVE,
            windDown,
          ),
          subject,
        });
      }
      for (const directive of DIRECTIVES) {
        all.push({
          notice: formatShortNotice(decision(true), subject, directive, {
            at: 500_000,
            kind: 'set',
          }),
          subject,
        });
      }
    }
    return all;
  }

  test('the marker first, the token last on the first line, "context" in the count', () => {
    const all = everyShort();
    expect(all).toHaveLength(18);
    for (const {notice} of all) {
      expect(notice).toStartWith('[Automated Usage Check] ');
      expect(notice.split('\n')[0]).toEndWith('(notice-at=400000)');
      expect(notice.toLowerCase()).toContain('context');
      expect(notice.toLowerCase()).not.toContain('setpoint');
      expect(notice.toLowerCase()).not.toContain('quota');
    }
  });

  test('a subagent is told the number is its own, not the parent’s', () => {
    for (const {notice, subject} of everyShort()) {
      if (subject.scope === 'subagent') {
        expect(notice).toContain(
          "Your own context: 400k tokens (not the parent's).",
        );
      } else {
        expect(notice).toContain('Context: 400k tokens.');
        expect(notice).not.toContain('parent');
      }
    }
  });

  test('every FYI says "not a limit"; set and unread forbid a wind-down or handoff', () => {
    for (const subject of SUBJECTS) {
      for (const windDown of STATES) {
        const notice = formatShortNotice(
          decision(false),
          subject,
          SHORT_WRAP_UP_DIRECTIVE,
          windDown,
        );
        expect(notice.toLowerCase()).toContain('not a limit');
        expect(notice).not.toContain(SHORT_WRAP_UP_OPENING);
        if (windDown.kind !== 'none') {
          expect(notice).toContain('do not wind down or hand off');
        }
        if (windDown.kind === 'set') {
          expect(notice).toContain('before the wind-down notice at 500k');
        }
      }
    }
  });

  test('every wind-down says to finish the work in progress, then hand off at the next good stopping point', () => {
    for (const directive of DIRECTIVES) {
      expect(directive).toContain(
        'finish the work in progress, then hand off at the next good stopping point',
      );
    }
  });

  test('the short texts are at most 62% of the long ones', () => {
    const long = (wrapUp: boolean, subject: NoticeSubject, directive: string) =>
      formatNotice(
        decision(wrapUp),
        subject,
        USAGE_CHECK_DEFAULTS.setpoints,
        directive,
        {at: 500_000, kind: 'set'},
      );
    const pairs: [string, string][] = [];
    for (const subject of SUBJECTS) {
      pairs.push([
        long(false, subject, WRAP_UP_DIRECTIVE),
        formatShortNotice(decision(false), subject, SHORT_WRAP_UP_DIRECTIVE, {
          at: 500_000,
          kind: 'set',
        }),
      ]);
      pairs.push([
        long(true, subject, WRAP_UP_DIRECTIVE),
        formatShortNotice(decision(true), subject, SHORT_WRAP_UP_DIRECTIVE, {
          at: 500_000,
          kind: 'set',
        }),
      ]);
    }
    pairs.push([
      long(true, {scope: 'session'}, HANDOFF_WRAP_UP_DIRECTIVE),
      formatShortNotice(
        decision(true),
        {scope: 'session'},
        SHORT_HANDOFF_CALL_WRAP_UP_DIRECTIVE,
        {at: 500_000, kind: 'set'},
      ),
    ]);
    for (const [before, after] of pairs) {
      expect(after.length).toBeLessThanOrEqual(Math.ceil(before.length * 0.62));
    }
  });

  test('counts round down, so a count never reads as a threshold not yet reached', () => {
    expect(formatThousands(400_125)).toBe('400k');
    expect(formatThousands(499_999)).toBe('499k');
    expect(formatThousands(1_234_567)).toBe('1,234k');
    expect(formatThousands(999)).toBe('999');
  });
});

describe('shortWrapUpDirectiveFor', () => {
  test('asks for the rule file only for a session whose handoff starts a successor', () => {
    let asked = 0;
    const ruleInstalled = (): boolean => {
      asked += 1;
      return true;
    };
    expect(
      shortWrapUpDirectiveFor({
        handoffSuccessor: false,
        ruleInstalled,
        scope: 'session',
      }),
    ).toBe(SHORT_WRAP_UP_DIRECTIVE);
    expect(
      shortWrapUpDirectiveFor({
        handoffSuccessor: true,
        ruleInstalled,
        scope: 'subagent',
      }),
    ).toBe(SHORT_WRAP_UP_DIRECTIVE);
    expect(asked).toBe(0);
    expect(
      shortWrapUpDirectiveFor({
        handoffSuccessor: true,
        ruleInstalled,
        scope: 'session',
      }),
    ).toBe(SHORT_HANDOFF_RULE_WRAP_UP_DIRECTIVE);
    expect(
      shortWrapUpDirectiveFor({
        handoffSuccessor: true,
        ruleInstalled: () => false,
        scope: 'session',
      }),
    ).toBe(SHORT_HANDOFF_CALL_WRAP_UP_DIRECTIVE);
  });
});

describe('noticeStyleOf (read by home-base context-audit)', () => {
  test('every long notice is long, every short one short', () => {
    for (const notice of [
      LONG_FYI_103K,
      LONG_WIND_DOWN_410K,
      LONG_HANDOFF_WIND_DOWN_410K,
      LONG_PLAYER_FYI_103K,
      LONG_PLAYER_WIND_DOWN_351K,
      // The text before home-base-qlxlp, still in transcripts.
      "[Automated Usage Check] This player subagent has now used 351,768 tokens of its OWN context, measured from its own transcript — this is your number, not the parent session's. This notice fires at preset token counts (this one at 350,000). (notice-at=350000)",
    ]) {
      expect(noticeStyleOf(notice)).toBe('long');
    }
    for (const notice of [
      SHORT_FYI_103K,
      SHORT_FYI_NONE_103K,
      SHORT_FYI_UNREAD_103K,
      SHORT_WIND_DOWN_410K,
      SHORT_RULE_WIND_DOWN_410K,
      SHORT_CALL_WIND_DOWN_410K,
      SHORT_PLAYER_FYI_103K,
      SHORT_PLAYER_WIND_DOWN_351K,
    ]) {
      expect(noticeStyleOf(notice)).toBe('short');
    }
  });

  test('another handler’s text before the notice does not change its style', () => {
    expect(noticeStyleOf(`[thread] session x\n\n${SHORT_FYI_103K}`)).toBe(
      'short',
    );
    expect(noticeStyleOf('[Automated Usage Check] FYI (notice-at=1)')).toBe(
      'unknown',
    );
    expect(noticeStyleOf('no marker')).toBe('unknown');
  });
});
