/**
 * The one-line hook mirror (home-base-jj6lf.4 Part A; epic home-base-jj6lf D2,
 * D6), behind `componentConfig["hook-output"].oneLineMirror`, default off.
 *
 * Three halves:
 *  - OFF is today's output, byte for byte: literal JSON pinned for every
 *    builder, read through the knob (absent files, and the env override);
 *  - ON joins a message of 2 to 12 non-empty lines into one, never touches
 *    what Claude reads, and reads the knob only when it would matter;
 *  - usage-check still reads a wind-down notice's state back from the joined
 *    `hook_system_message` (the coupling the epic found on 2026-12-09).
 *
 * NEGATIVE CONTROLS (run by hand, recorded on home-base-jj6lf.4): reverting
 * `noticeCarriesWrapUp` in src/usage-check.ts to read only `\n` fails the
 * "wind-down notice … joined" tests on `lastNoticeHadWrapUp` (false, not
 * true); making `applyOneLineMirror` join whatever the setting says fails the
 * "off is today's output" pins.
 */

import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {
  emitHookOutput,
  type HandlerRunResult,
  hookOutputJson,
  joinMirrorLines,
  mergeHandlerOutputs,
  ONE_LINE_MIRROR_ENV,
  ONE_LINE_MIRROR_MAX_LINES,
  ONE_LINE_MIRROR_SEPARATOR,
  oneLineMirrorEnabled,
  renderHookOutput,
  stopBlockJson,
} from '../src/hook-output';
import {
  formatNotice,
  readTranscriptFacts,
  USAGE_CHECK_DEFAULTS,
  WRAP_UP_DIRECTIVE,
} from '../src/usage-check';
import {captureWriteStdout} from './capture-stdout';

const TIME_LINE = '🕐 Tue Dec 9, 9:14 pm (prompt submitted)';
const THREAD_LINE =
  '[thread] Session home-base: 3 requests open. Before you yield, run `bun run justin-sdk thread status`.';
const PROMPT_TEXT = `${TIME_LINE}\n${THREAD_LINE}`;

function lines(n: number): string {
  return Array.from({length: n}, (_, i) => `line ${i + 1}`).join('\n');
}

function handlerRun(id: string, json: unknown): HandlerRunResult {
  return {
    exitCode: 0,
    id,
    spawnError: null,
    stderr: '',
    stdout: `${JSON.stringify(json)}\n`,
    timedOut: false,
    timeoutMs: 25_000,
  };
}

/** Two handlers on one prompt: the time check and the [thread] line. */
function promptRuns(): HandlerRunResult[] {
  return [
    handlerRun(
      'time-check',
      hookOutputJson({event: 'UserPromptSubmit', forClaude: TIME_LINE}),
    ),
    handlerRun(
      'thread-capture',
      hookOutputJson({event: 'UserPromptSubmit', forClaude: THREAD_LINE}),
    ),
  ];
}

// ---------------------------------------------------------------------------
// A scratch config home and project root for the knob reads
// ---------------------------------------------------------------------------

let scratch = '';
let savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  ONE_LINE_MIRROR_ENV,
  'XDG_CONFIG_HOME',
  'CLAUDE_PROJECT_DIR',
] as const;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'one-line-mirror-'));
  mkdirSync(join(scratch, 'config', 'justin-sdk'), {recursive: true});
  mkdirSync(join(scratch, 'repo'), {recursive: true});
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.XDG_CONFIG_HOME = join(scratch, 'config');
  process.env.CLAUDE_PROJECT_DIR = join(scratch, 'repo');
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(scratch, {force: true, recursive: true});
});

function writeKnob(where: 'repo' | 'user', value: unknown): void {
  const path =
    where === 'user'
      ? join(scratch, 'config', 'justin-sdk', 'config.json')
      : join(scratch, 'repo', 'justin-sdk.config.json');
  writeFileSync(
    path,
    JSON.stringify({componentConfig: {'hook-output': {oneLineMirror: value}}}),
  );
}

function emitted(run: () => void): string {
  let out = '';
  const spy = captureWriteStdout((text) => {
    out += text;
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return out;
}

// ---------------------------------------------------------------------------
// OFF: today's output, byte for byte (D2)
// ---------------------------------------------------------------------------

/** The literal output every builder printed before home-base-jj6lf.4. */
const TODAY_PROMPT_JSON =
  '{"hookSpecificOutput":{"additionalContext":"🕐 Tue Dec 9, 9:14 pm (prompt submitted)\\n[thread] Session home-base: 3 requests open. Before you yield, run `bun run justin-sdk thread status`.","hookEventName":"UserPromptSubmit"},"systemMessage":"🕐 Tue Dec 9, 9:14 pm (prompt submitted)\\n[thread] Session home-base: 3 requests open. Before you yield, run `bun run justin-sdk thread status`."}\n';

const TODAY_MERGED_JSON =
  '{"hookSpecificOutput":{"additionalContext":"🕐 Tue Dec 9, 9:14 pm (prompt submitted)\\n\\n[thread] Session home-base: 3 requests open. Before you yield, run `bun run justin-sdk thread status`.","hookEventName":"UserPromptSubmit"},"systemMessage":"🕐 Tue Dec 9, 9:14 pm (prompt submitted)\\n\\n[thread] Session home-base: 3 requests open. Before you yield, run `bun run justin-sdk thread status`."}\n';

describe('off is today’s output, byte for byte (D2)', () => {
  test('renderHookOutput with no setting', () => {
    expect(
      renderHookOutput({event: 'UserPromptSubmit', forClaude: PROMPT_TEXT}),
    ).toBe(TODAY_PROMPT_JSON);
  });

  test('emitHookOutput with the knob in neither file', () => {
    delete process.env[ONE_LINE_MIRROR_ENV];
    expect(
      emitted(() =>
        emitHookOutput({event: 'UserPromptSubmit', forClaude: PROMPT_TEXT}),
      ),
    ).toBe(TODAY_PROMPT_JSON.slice(0, -1));
  });

  test('emitHookOutput with the knob false in the repo over true in the user file', () => {
    delete process.env[ONE_LINE_MIRROR_ENV];
    writeKnob('user', true);
    writeKnob('repo', false);
    expect(
      emitted(() =>
        emitHookOutput({event: 'UserPromptSubmit', forClaude: PROMPT_TEXT}),
      ),
    ).toBe(TODAY_PROMPT_JSON.slice(0, -1));
  });

  test('emitHookOutput with the env override off over a true repo file', () => {
    process.env[ONE_LINE_MIRROR_ENV] = 'off';
    writeKnob('repo', true);
    expect(
      emitted(() =>
        emitHookOutput({event: 'UserPromptSubmit', forClaude: PROMPT_TEXT}),
      ),
    ).toBe(TODAY_PROMPT_JSON.slice(0, -1));
  });

  test('a knob file that is not JSON, or holds a non-boolean, leaves it off', () => {
    delete process.env[ONE_LINE_MIRROR_ENV];
    writeFileSync(join(scratch, 'repo', 'justin-sdk.config.json'), '{not json');
    writeKnob('user', 'yes');
    expect(
      emitted(() =>
        emitHookOutput({event: 'UserPromptSubmit', forClaude: PROMPT_TEXT}),
      ),
    ).toBe(TODAY_PROMPT_JSON.slice(0, -1));
  });

  test('forJustin plus the mirror', () => {
    expect(
      renderHookOutput({
        event: 'SessionStart',
        forClaude: 'rule a\nrule b',
        forJustin: 'Rules: fresh',
      }),
    ).toBe(
      '{"hookSpecificOutput":{"additionalContext":"rule a\\nrule b","hookEventName":"SessionStart"},"systemMessage":"Rules: fresh\\n\\n↓ also sent to Claude (2 lines):\\nrule a\\nrule b"}\n',
    );
  });

  test('stopBlockJson with the knob off', () => {
    expect(JSON.stringify(stopBlockJson('first\nsecond'))).toBe(
      '{"decision":"block","reason":"first\\nsecond","systemMessage":"first\\nsecond"}',
    );
  });

  test('mergeHandlerOutputs with no setting', () => {
    expect(mergeHandlerOutputs('UserPromptSubmit', promptRuns()).stdout).toBe(
      TODAY_MERGED_JSON,
    );
  });
});

// ---------------------------------------------------------------------------
// ON: one line for Justin, nothing changed for Claude
// ---------------------------------------------------------------------------

describe('joinMirrorLines', () => {
  test(`2 to ${ONE_LINE_MIRROR_MAX_LINES} non-empty lines become one, empty lines dropped`, () => {
    expect(joinMirrorLines('a\n\n  b  \n\nc\n')).toBe('a · b · c');
    const twelve = lines(ONE_LINE_MIRROR_MAX_LINES);
    expect(joinMirrorLines(twelve)).toBe(
      twelve.split('\n').join(ONE_LINE_MIRROR_SEPARATOR),
    );
  });

  test(`${ONE_LINE_MIRROR_MAX_LINES + 1} lines keep their lines`, () => {
    const thirteen = lines(ONE_LINE_MIRROR_MAX_LINES + 1);
    expect(joinMirrorLines(thirteen)).toBe(thirteen);
  });

  test('one line, or nothing, is returned unchanged', () => {
    expect(joinMirrorLines('only\n')).toBe('only\n');
    expect(joinMirrorLines('')).toBe('');
  });
});

describe('on: one line for Justin', () => {
  test('hookOutputJson joins systemMessage and leaves additionalContext alone', () => {
    const json = hookOutputJson(
      {event: 'UserPromptSubmit', forClaude: PROMPT_TEXT},
      {oneLine: true},
    );
    expect(json?.systemMessage).toBe(`${TIME_LINE} · ${THREAD_LINE}`);
    expect(json?.hookSpecificOutput?.additionalContext).toBe(PROMPT_TEXT);
  });

  test('emitHookOutput follows the repo file, the user file and the env override', () => {
    const joined = `${TIME_LINE} · ${THREAD_LINE}`;
    const message = {event: 'UserPromptSubmit', forClaude: PROMPT_TEXT};
    const systemMessageOf = (): unknown =>
      (
        JSON.parse(emitted(() => emitHookOutput(message))) as {
          systemMessage: unknown;
        }
      ).systemMessage;

    delete process.env[ONE_LINE_MIRROR_ENV];
    writeKnob('user', true);
    expect(systemMessageOf()).toBe(joined);

    writeKnob('repo', true);
    writeKnob('user', false);
    expect(systemMessageOf()).toBe(joined);

    writeKnob('repo', false);
    process.env[ONE_LINE_MIRROR_ENV] = 'on';
    expect(systemMessageOf()).toBe(joined);
  });

  test('a message longer than the limit keeps its lines', () => {
    const long = lines(ONE_LINE_MIRROR_MAX_LINES + 1);
    expect(
      hookOutputJson({event: 'SessionStart', forClaude: long}, {oneLine: true})
        ?.systemMessage,
    ).toBe(long);
  });

  test('the dispatcher’s merged message is one line: the time check and the [thread] line together', () => {
    const merged = mergeHandlerOutputs('UserPromptSubmit', promptRuns(), {
      oneLine: true,
    });
    const json = JSON.parse(merged.stdout) as {
      hookSpecificOutput: {additionalContext: string};
      systemMessage: string;
    };
    expect(json.systemMessage).toBe(`${TIME_LINE} · ${THREAD_LINE}`);
    expect(json.hookSpecificOutput.additionalContext).toBe(
      `${TIME_LINE}\n\n${THREAD_LINE}`,
    );
  });

  test('a Stop block: the reason Claude reads keeps its lines', () => {
    const block = stopBlockJson('first\nsecond', {oneLine: true});
    expect(block.reason).toBe('first\nsecond');
    expect(block.systemMessage).toBe('first · second');
  });

  test('the knob is not read when joining would change nothing', () => {
    let asked = 0;
    const setting = (): boolean => {
      asked += 1;
      return true;
    };
    hookOutputJson(
      {event: 'UserPromptSubmit', forClaude: TIME_LINE},
      {
        oneLine: setting,
      },
    );
    hookOutputJson(
      {event: 'SessionStart', forClaude: lines(ONE_LINE_MIRROR_MAX_LINES + 5)},
      {oneLine: setting},
    );
    expect(asked).toBe(0);
    hookOutputJson(
      {event: 'UserPromptSubmit', forClaude: PROMPT_TEXT},
      {
        oneLine: setting,
      },
    );
    expect(asked).toBe(1);
  });

  test('oneLineMirrorEnabled: repo wins over user, the env wins over both', () => {
    const env = {XDG_CONFIG_HOME: join(scratch, 'config')};
    const projectRoot = join(scratch, 'repo');
    expect(oneLineMirrorEnabled({env, projectRoot})).toBe(false);
    writeKnob('user', true);
    expect(oneLineMirrorEnabled({env, projectRoot})).toBe(true);
    writeKnob('repo', false);
    expect(oneLineMirrorEnabled({env, projectRoot})).toBe(false);
    expect(
      oneLineMirrorEnabled({
        env: {...env, [ONE_LINE_MIRROR_ENV]: 'on'},
        projectRoot,
      }),
    ).toBe(true);
    expect(oneLineMirrorEnabled({env, projectRoot: null})).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// usage-check reads the joined form back (epic: "Coupling found 2026-12-09")
// ---------------------------------------------------------------------------

function attachment(type: string, content: unknown): unknown {
  return {
    attachment: {
      content,
      hookEvent: 'PostToolBatch',
      hookName: 'PostToolBatch',
      type,
    },
    isSidechain: false,
    timestamp: '2026-12-09T21:00:01.000Z',
    type: 'attachment',
  };
}

function assistant(contextTokens: number): unknown {
  return {
    isSidechain: false,
    message: {
      role: 'assistant',
      usage: {
        cache_creation_input_tokens: 1_000,
        cache_read_input_tokens: contextTokens - 1_002,
        input_tokens: 2,
        output_tokens: 500,
      },
    },
    timestamp: '2026-12-09T21:00:00.000Z',
    type: 'assistant',
  };
}

/** The notice's two transcript records, with Justin's copy one line. */
function factsForJoined(
  notice: string,
  options: {withClaudeCopy: boolean},
): ReturnType<typeof readTranscriptFacts> {
  const merged = mergeHandlerOutputs(
    'PostToolBatch',
    [
      handlerRun(
        'usage-check',
        hookOutputJson(
          {event: 'PostToolBatch', forClaude: notice},
          {oneLine: true},
        ),
      ),
      handlerRun(
        'quiet',
        hookOutputJson(
          {event: 'PostToolBatch', forClaude: 'Quiet mode ended.'},
          {oneLine: true},
        ),
      ),
    ],
    {oneLine: true},
  );
  const json = JSON.parse(merged.stdout) as {
    hookSpecificOutput: {additionalContext: string};
    systemMessage: string;
  };
  expect(json.systemMessage).not.toContain('\n');
  const path = join(scratch, 'transcript.jsonl');
  const records = [
    ...(options.withClaudeCopy
      ? [
          attachment('hook_additional_context', [
            json.hookSpecificOutput.additionalContext,
          ]),
        ]
      : []),
    // Last, so the backwards scan meets Justin's joined copy first.
    attachment('hook_system_message', json.systemMessage),
    assistant(430_000),
  ];
  writeFileSync(path, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
  return readTranscriptFacts({lowestSetpoint: 100_000, transcriptPath: path});
}

describe('usage-check reads a notice’s state back from the joined mirror', () => {
  const windDown = formatNotice(
    {contextTokens: 412_345, reason: 'ascend', setpoint: 400_000, wrapUp: true},
    {scope: 'session'},
    USAGE_CHECK_DEFAULTS.setpoints,
    WRAP_UP_DIRECTIVE,
  );
  const fyi = formatNotice(
    {
      contextTokens: 312_345,
      reason: 'ascend',
      setpoint: 300_000,
      wrapUp: false,
    },
    {scope: 'session'},
    USAGE_CHECK_DEFAULTS.setpoints,
  );

  test('a wind-down notice, joined, with Claude’s copy before it: told', () => {
    const facts = factsForJoined(windDown, {withClaudeCopy: true});
    expect(facts.lastAnnouncedSetpoint).toBe(400_000);
    expect(facts.lastNoticeHadWrapUp).toBe(true);
  });

  test('a wind-down notice, joined, alone in the transcript: told', () => {
    const facts = factsForJoined(windDown, {withClaudeCopy: false});
    expect(facts.lastAnnouncedSetpoint).toBe(400_000);
    expect(facts.lastNoticeHadWrapUp).toBe(true);
  });

  test('an FYI notice, joined with another handler’s line after it: not told', () => {
    const facts = factsForJoined(fyi, {withClaudeCopy: false});
    expect(facts.lastAnnouncedSetpoint).toBe(300_000);
    expect(facts.lastNoticeHadWrapUp).toBe(false);
  });
});
