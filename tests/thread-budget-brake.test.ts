/**
 * The chain budget's heads-ups and brake (home-base-5pvrz.4, epic
 * home-base-5pvrz B4 and B7): src/thread/budget-brake.ts and budget-notice.ts.
 *
 * Every test points JUSTIN_THREADS_STATE_DIR at a temp dir and injects the
 * knobs and the measurement, so nothing reads or writes the real ledgers,
 * notices or brake state. The env is built from scratch, never from
 * process.env.
 */

import type {
  BudgetHookDeps,
  BudgetHookKnobs,
  BudgetVerdict,
} from '../src/thread/budget-brake';

import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {budgetHook} from '../src/thread/budget-brake';
import {sessionBudgetPaused} from '../src/thread/budget-brake-state';
import {latestTypedLine} from '../src/thread/budget-guard';
import {
  budgetDir,
  grantsLedgerPath,
  serializeGrantLine,
} from '../src/thread/budget-ledger';
import {noticesPath, readNoticeRecord} from '../src/thread/budget-notice';

const SESSION = '11111111-2222-3333-4444-555555555555';
const ROOT = 'test-chain-root';
const T0 = Date.parse('2026-12-05T12:00:00.000Z');
const MIN = 60_000;

let dir: string;
let env: Record<string, string>;
let transcript: string;
let knobs: BudgetHookKnobs;
let verdict: BudgetVerdict | (() => never);
let measured: number;
let knobReads: number;
let logged: Record<string, unknown>[];

/** An unattended non-mayor chain at $250 of $200, unless patched. */
function over(
  patch: Partial<Extract<BudgetVerdict, {kind: 'measured'}>> = {},
): BudgetVerdict {
  return {
    attendance: 'unattended',
    attendanceReason: null,
    budgetAtLeast: [],
    budgetUsd: 200,
    chainRoot: ROOT,
    isMayor: false,
    kind: 'measured',
    latestTypedAt: null,
    spentAtLeast: [],
    spentUsd: 250,
    title: 'A test chain',
    ...patch,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'budget-brake-'));
  env = {
    CLAUDE_PROJECT_DIR: dir,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(dir, 'state'),
  };
  transcript = join(dir, 'transcript.jsonl');
  writeFileSync(transcript, '');
  knobs = {
    attendedGraceMinutes: 30,
    defaultUsd: 200,
    mayorDefaultUsd: 200,
    mode: 'enforce',
    recheckSeconds: 60,
    warnPercent: 75,
  };
  verdict = over();
  measured = 0;
  knobReads = 0;
  logged = [];
});

afterEach(() => {
  rmSync(dir, {force: true, recursive: true});
});

function deps(): Partial<BudgetHookDeps> {
  return {
    knobs: () => {
      knobReads += 1;
      return Promise.resolve(knobs);
    },
    log: (line) => {
      logged.push(line);
      return null;
    },
    measure: () => {
      measured += 1;
      if (typeof verdict === 'function') verdict();
      return Promise.resolve(verdict as BudgetVerdict);
    },
  };
}

function payload(
  event: 'PostToolBatch' | 'PreToolUse',
  call: {agentId?: string; command?: string; tool?: string} = {},
): string {
  return JSON.stringify({
    ...(call.agentId == null ? {} : {agent_id: call.agentId}),
    cwd: dir,
    hook_event_name: event,
    session_id: SESSION,
    tool_input: call.command == null ? {} : {command: call.command},
    tool_name: call.tool ?? 'Bash',
    transcript_path: transcript,
  });
}

function run(
  event: 'PostToolBatch' | 'PreToolUse',
  nowMs: number,
  call: {agentId?: string; command?: string; tool?: string} = {
    command: 'ls',
  },
) {
  return budgetHook({env, nowMs, stdin: payload(event, call)}, deps());
}

/** The 100 % heads-up as sent at `atMs` for a budget level. */
function told(atMs: number, budgetUsd = 200): void {
  const path = noticesPath(ROOT, env);
  mkdirSync(join(budgetDir(env), 'notices'), {recursive: true});
  writeFileSync(
    path,
    JSON.stringify({
      chainRoot: ROOT,
      sent: [
        {
          at: new Date(atMs).toISOString(),
          budgetUsd,
          percent: 100,
          sessionId: SESSION,
          spentUsd: 250,
          threshold: 'full',
        },
      ],
      version: 1,
    }),
  );
}

function grant(usd: number, atMs: number): void {
  mkdirSync(budgetDir(env), {recursive: true});
  appendFileSync(
    grantsLedgerPath(env),
    serializeGrantLine({
      askId: 'B101',
      at: new Date(atMs).toISOString(),
      bySessionId: 'justin',
      chainRoot: ROOT,
      note: null,
      usd,
    }),
  );
}

function contextOf(stdout: string): {
  additionalContext: string;
  systemMessage: string;
} {
  const json = JSON.parse(stdout) as {
    hookSpecificOutput: {additionalContext: string; hookEventName: string};
    systemMessage: string;
  };
  expect(json.hookSpecificOutput.hookEventName).toBe('PostToolBatch');
  return {
    additionalContext: json.hookSpecificOutput.additionalContext,
    systemMessage: json.systemMessage,
  };
}

// ---------------------------------------------------------------------------
// The heads-ups (B4)
// ---------------------------------------------------------------------------

const ASK_LINE =
  "If you expect to need more, run `bun run justin-sdk thread budget ask --usd <N> --why '<what you will build, why it is worth it, how you estimated>'`, send the push text it prints with your PushNotification tool, then carry on.";

const WARN_TEXT = [
  'Budget heads-up: this session chain has spent $150.00 of its $200.00 usage budget (75 %).',
  '',
  'This is a heads-up, not a stop. Keep working on what you are doing. There is no hidden limit to anticipate.',
  '',
  ASK_LINE,
].join('\n');

const FULL_TEXT = [
  'Budget heads-up: this session chain has spent $250.00 of its $200.00 usage budget (125 %).',
  '',
  'This is a heads-up, not a stop. Keep working on what you are doing. There is no hidden limit to anticipate.',
  '',
  ASK_LINE,
  '',
  'This chain has reached its budget. If Justin has not typed in this chain for 30 minutes, tool calls will pause until he approves more, but not sooner than 15 minutes after this notice.',
].join('\n');

const MAYOR_FULL_TEXT = [
  'Budget heads-up: this session chain has spent $250.00 of its $200.00 usage budget (125 %).',
  '',
  'This is a heads-up, not a stop. Keep working on what you are doing. There is no hidden limit to anticipate.',
  '',
  ASK_LINE,
  '',
  'This chain has reached its budget. The mayor is never paused.',
].join('\n');

/**
 * Every mode but enforce gets Justin's text, word for word (home-base-5igc3.92,
 * his answer to Q683, 2026-12-16): the same at 75 % and 100 %, mayor or not.
 * The spend sentence is its one slot, passed in whole by each test.
 */
function notifyText(spendSentence: string): string {
  return [
    'Budget (beta): This is an experimental tool. Do NOT stop your work or ask a blocking question related to the budget.',
    '',
    `${spendSentence} At your next opportunity estimate how much additional usage will be needed to complete the open requests in this chain, and submit a request for additional budget with the command \`bun run justin-sdk thread budget ask --usd <N> --why <rationale>\`.`,
    '',
    'Budget requests are for experimentation only and should be considered strictly non-blocking until further notice.',
  ].join('\n');
}

const NOTIFY_FULL_TEXT = notifyText(
  'This chain has used $250.00 of budgeted usage.',
);

describe('the heads-ups (B4)', () => {
  test('the warn heads-up fires once at warnPercent, word for word, mirrored to Justin', async () => {
    verdict = over({spentUsd: 150});
    const first = await run('PostToolBatch', T0);
    expect(first.notice).toBe('warn');
    expect(first.exitCode).toBe(0);
    const out = contextOf(first.stdout);
    expect(out.additionalContext).toBe(WARN_TEXT);
    expect(out.systemMessage).toBe(WARN_TEXT);
    // Once: a later batch, past the cache, sends nothing.
    const second = await run('PostToolBatch', T0 + 2 * MIN);
    expect(measured).toBe(2);
    expect(second.notice).toBeNull();
    expect(second.stdout).toBe('');
  });

  test('warn, then 100 %, then nothing', async () => {
    verdict = over({spentUsd: 150});
    expect((await run('PostToolBatch', T0)).notice).toBe('warn');
    verdict = over({spentUsd: 250});
    const full = await run('PostToolBatch', T0 + 2 * MIN);
    expect(full.notice).toBe('full');
    expect(contextOf(full.stdout).additionalContext).toBe(FULL_TEXT);
    expect((await run('PostToolBatch', T0 + 4 * MIN)).notice).toBeNull();
  });

  test('a chain first seen past 100 % is told once, and its 75 % is settled with it', async () => {
    const full = await run('PostToolBatch', T0);
    expect(full.notice).toBe('full');
    const read = readNoticeRecord(ROOT, env);
    expect(read.kind).toBe('read');
    if (read.kind !== 'read') return;
    expect(read.record.sent.map((one) => one.threshold).sort()).toEqual([
      'full',
      'warn',
    ]);
    expect((await run('PostToolBatch', T0 + 2 * MIN)).notice).toBeNull();
  });

  test('a mayor chain is told it is never paused', async () => {
    verdict = over({isMayor: true});
    const full = await run('PostToolBatch', T0);
    expect(contextOf(full.stdout).additionalContext).toBe(MAYOR_FULL_TEXT);
  });

  test('a grant raises the level and re-arms both thresholds', async () => {
    expect((await run('PostToolBatch', T0)).notice).toBe('full');
    verdict = over({budgetUsd: 400, spentUsd: 310});
    expect((await run('PostToolBatch', T0 + 2 * MIN)).notice).toBe('warn');
    verdict = over({budgetUsd: 400, spentUsd: 400});
    expect((await run('PostToolBatch', T0 + 4 * MIN)).notice).toBe('full');
    expect((await run('PostToolBatch', T0 + 6 * MIN)).notice).toBeNull();
  });

  test('below warnPercent: no notice and no record', async () => {
    verdict = over({spentUsd: 149});
    const result = await run('PostToolBatch', T0);
    expect(result.notice).toBeNull();
    expect(existsSync(noticesPath(ROOT, env))).toBe(false);
  });

  test('a subagent’s batch gets no heads-up and measures nothing', async () => {
    const result = await run('PostToolBatch', T0, {agentId: 'a1'});
    expect(result.notice).toBeNull();
    expect(measured).toBe(0);
  });

  test('a notice record that cannot be read sends nothing and says why', async () => {
    mkdirSync(join(budgetDir(env), 'notices'), {recursive: true});
    writeFileSync(noticesPath(ROOT, env), 'not json');
    const result = await run('PostToolBatch', T0);
    expect(result.notice).toBeNull();
    expect(result.stderr).toContain('no heads-up was sent');
  });

  test('notify mode sends the heads-ups too', async () => {
    knobs = {...knobs, mode: 'notify'};
    expect((await run('PostToolBatch', T0)).notice).toBe('full');
  });

  // home-base-5igc3.92: every mode but enforce gets Justin's beta text, and
  // enforce keeps its own. Negative controls in scripts/budget-brake-controls.ts:
  // NC14 (notify gets the enforce text), NC15 (enforce gets the beta text),
  // NC16 (the enforce mayor line) and NC17 (his wording drifts).
  test('notify mode: the 75 % heads-up is the beta text, word for word', async () => {
    knobs = {...knobs, mode: 'notify'};
    verdict = over({spentUsd: 150});
    const warn = await run('PostToolBatch', T0);
    expect(warn.notice).toBe('warn');
    const out = contextOf(warn.stdout);
    const text = notifyText('This chain has used $150.00 of budgeted usage.');
    expect(out.additionalContext).toBe(text);
    expect(out.systemMessage).toBe(text);
  });

  test('notify mode: the 100 % heads-up is the beta text, word for word', async () => {
    knobs = {...knobs, mode: 'notify'};
    const full = await run('PostToolBatch', T0);
    expect(full.notice).toBe('full');
    const out = contextOf(full.stdout);
    expect(out.additionalContext).not.toContain('will pause');
    expect(out.additionalContext).toBe(NOTIFY_FULL_TEXT);
    expect(out.systemMessage).toBe(NOTIFY_FULL_TEXT);
    // D6: no line ends in a space.
    expect(
      out.additionalContext.split('\n').filter((line) => line.endsWith(' ')),
    ).toEqual([]);
  });

  test('notify mode: a spend that may be higher says at least, word for word', async () => {
    knobs = {...knobs, mode: 'notify'};
    verdict = over({spentAtLeast: ['a transcript could not be read']});
    const full = await run('PostToolBatch', T0);
    expect(full.notice).toBe('full');
    expect(contextOf(full.stdout).additionalContext).toBe(
      notifyText('This chain has used at least $250.00 of budgeted usage.'),
    );
  });

  test('enforce mode: the 100 % heads-up names the pause, word for word', async () => {
    knobs = {...knobs, mode: 'enforce'};
    const full = await run('PostToolBatch', T0);
    expect(full.notice).toBe('full');
    expect(contextOf(full.stdout).additionalContext).toBe(FULL_TEXT);
  });

  test('notify mode: a mayor chain gets the same beta text, word for word', async () => {
    knobs = {...knobs, mode: 'notify'};
    verdict = over({isMayor: true});
    const full = await run('PostToolBatch', T0);
    const out = contextOf(full.stdout);
    expect(out.additionalContext).toBe(NOTIFY_FULL_TEXT);
    expect(out.systemMessage).toBe(NOTIFY_FULL_TEXT);
  });
});

// ---------------------------------------------------------------------------
// The brake (B7)
// ---------------------------------------------------------------------------

describe('the brake (B7), mode enforce', () => {
  test('an unattended over-budget chain told 15 minutes ago is denied, and told it is a stop', async () => {
    told(T0 - 15 * MIN);
    const result = await run('PreToolUse', T0);
    expect(result.action).toBe('deny');
    expect(result.exitCode).toBe(2);
    const lines = result.stderr.split('\n');
    expect(lines[0]).toBe(
      'thread budget: this session is PAUSED by its usage budget. This is a stop, not a heads-up.',
    );
    expect(result.stderr).toContain(
      'Its session chain "A test chain" (test-chain-root) has spent $250.00 of its $200.00 budget, and Justin has not typed in the chain for 30 minutes.',
    );
    expect(result.stderr).toContain(
      "Step 1: if you have not already asked since the heads-up, run `bun run justin-sdk thread budget ask --usd <N> --why '<what you will build, why it is worth it, how you estimated>'`.",
    );
    expect(result.stderr).toContain(
      'Step 2: send the push text it prints with your PushNotification tool.',
    );
    expect(result.stderr).toContain(
      'Step 3: end your turn. Justin approves more with /budget; Justin typing in this chain also lifts the pause.',
    );
    expect(logged.some((line) => line.kind === 'brake')).toBe(true);
  });

  test('the allow-list passes while paused, and nothing else does', async () => {
    told(T0 - 20 * MIN);
    const allowed = [
      {command: "bun run justin-sdk thread budget ask --usd 50 --why 'tests'"},
      {command: 'bun run justin-sdk thread budget status'},
      {command: 'bun run justin-sdk thread status'},
      {command: "bun run justin-sdk thread ask 'q' --priority 3"},
      {
        command:
          'cd /x && bun run justin-sdk thread budget ask --usd 5 --why x',
      },
      {command: './node_modules/.bin/justin-sdk thread budget ask --usd 5'},
      {tool: 'PushNotification'},
      {tool: 'ToolSearch'},
      {tool: 'SubagentHandback'},
    ];
    for (const call of allowed) {
      const result = await run('PreToolUse', T0, call);
      expect({action: result.action, call}).toEqual({
        action: 'allowListed',
        call,
      });
    }
    const denied = [
      {command: 'ls'},
      {command: 'bun run justin-sdk thread quota'},
      {command: 'bun run justin-sdk thread handoff'},
      {command: "git commit -m 'x'"},
      {command: 'bun run justin-sdk thread budget ask --usd 5 --why x; rm y'},
      {command: 'echo $(rm -rf y) && bun run justin-sdk thread status'},
      {tool: 'Edit'},
      {tool: 'Agent'},
    ];
    for (const call of denied) {
      const result = await run('PreToolUse', T0, call);
      expect({action: result.action, call}).toEqual({action: 'deny', call});
    }
  });

  test('TOLD BEFORE PAUSED: never told, told under 15 minutes ago, or told at another level: allowed', async () => {
    expect((await run('PreToolUse', T0)).action).toBe('allowNotTold');
    told(T0 - 14 * MIN);
    expect((await run('PreToolUse', T0)).action).toBe('allowNotTold');
    told(T0 - 60 * MIN, 100);
    expect((await run('PreToolUse', T0)).action).toBe('allowNotTold');
    told(T0 - 15 * MIN);
    expect((await run('PreToolUse', T0)).action).toBe('deny');
  });

  test('the heads-up then the pause, end to end: PostToolBatch tells, PreToolUse waits 15 minutes', async () => {
    expect((await run('PostToolBatch', T0)).notice).toBe('full');
    expect((await run('PreToolUse', T0 + MIN)).action).toBe('allowNotTold');
    expect((await run('PreToolUse', T0 + 15 * MIN)).action).toBe('deny');
  });

  test('a mayor chain is never denied', async () => {
    verdict = over({isMayor: true});
    told(T0 - 60 * MIN);
    const result = await run('PreToolUse', T0);
    expect(result.action).toBe('allowMayor');
    expect(result.exitCode).toBe(0);
  });

  test('an attended chain is never denied', async () => {
    verdict = over({attendance: 'attended'});
    told(T0 - 60 * MIN);
    const result = await run('PreToolUse', T0);
    expect(result.action).toBe('allowAttended');
    expect(result.exitCode).toBe(0);
  });

  test('under budget is allowed; a lower bound that already reaches the budget still pauses', async () => {
    told(T0 - 60 * MIN);
    verdict = over({spentUsd: 199.99});
    expect((await run('PreToolUse', T0)).action).toBe('allowUnder');
    verdict = over({spentAtLeast: ['one file unreadable'], spentUsd: 200});
    expect((await run('PreToolUse', T0 + 2 * MIN)).action).toBe('deny');
  });

  test('a grant newer than the cached decision lifts the brake on the next call', async () => {
    told(T0 - 60 * MIN);
    expect((await run('PreToolUse', T0)).action).toBe('deny');
    expect(measured).toBe(1);
    // Within recheckSeconds and no grant: the cached decision stands.
    expect((await run('PreToolUse', T0 + 5_000)).action).toBe('deny');
    expect(measured).toBe(1);
    grant(300, T0 + 6_000);
    verdict = over({budgetUsd: 500});
    const next = await run('PreToolUse', T0 + 7_000);
    expect(measured).toBe(2);
    expect(next.action).toBe('allowUnder');
    expect(next.exitCode).toBe(0);
  });

  test('the cached state says paused after a deny, through an allow-listed call, and not after a grant (home-base-5pvrz.5)', async () => {
    told(T0 - 60 * MIN);
    expect(sessionBudgetPaused(SESSION, env)).toBe(false);
    expect((await run('PreToolUse', T0)).action).toBe('deny');
    expect(sessionBudgetPaused(SESSION, env)).toBe(true);
    const ask = await run('PreToolUse', T0 + 1_000, {
      command: "bun run justin-sdk thread budget ask --usd 50 --why 'x'",
    });
    expect(ask.action).toBe('allowListed');
    expect(sessionBudgetPaused(SESSION, env)).toBe(true);
    // A PostToolBatch recompute decides nothing and keeps it.
    await run('PostToolBatch', T0 + 2 * MIN);
    expect(sessionBudgetPaused(SESSION, env)).toBe(true);
    grant(300, T0 + 2 * MIN + 1_000);
    verdict = over({budgetUsd: 500});
    expect((await run('PreToolUse', T0 + 2 * MIN + 2_000)).action).toBe(
      'allowUnder',
    );
    expect(sessionBudgetPaused(SESSION, env)).toBe(false);
  });

  test('Justin typing in the session resets a paused decision at once', async () => {
    told(T0 - 60 * MIN);
    expect((await run('PreToolUse', T0)).action).toBe('deny');
    appendFileSync(
      transcript,
      `${JSON.stringify({
        message: {content: 'keep going, I am here', role: 'user'},
        timestamp: new Date(T0 + 2_000).toISOString(),
        type: 'user',
      })}\n`,
    );
    verdict = over({attendance: 'attended'});
    const next = await run('PreToolUse', T0 + 3_000);
    expect(measured).toBe(2);
    expect(next.action).toBe('allowAttended');
  });
});

describe('UNKNOWN ALLOWS (an exception to quota-brake D10)', () => {
  const cases: [string, () => void][] = [
    [
      'the measurement throws',
      () => {
        verdict = () => {
          throw new Error('boom');
        };
      },
    ],
    [
      'the session is in no chain',
      () => {
        verdict = {kind: 'unknown', reason: 'not in the sessions index'};
      },
    ],
    [
      'attendance cannot be read',
      () => {
        verdict = over({
          attendance: 'unknown',
          attendanceReason: 'transcript unreadable',
        });
      },
    ],
    [
      'the spend is a lower bound under the budget',
      () => {
        verdict = over({spentAtLeast: ['x unreadable'], spentUsd: 150});
      },
    ],
    [
      'the budget may be higher',
      () => {
        verdict = over({budgetAtLeast: ['a grant line is malformed']});
      },
    ],
  ];
  for (const [name, arrange] of cases) {
    test(`${name}: allowed, said once per recompute`, async () => {
      told(T0 - 60 * MIN);
      arrange();
      const first = await run('PreToolUse', T0);
      expect(first.action).toBe('allowUnknown');
      expect(first.exitCode).toBe(0);
      expect(first.stderr).toContain(
        'allowed: the budget could not be measured',
      );
      const cached = await run('PreToolUse', T0 + 5_000);
      expect(cached.action).toBe('allowUnknown');
      expect(cached.stderr).toBe('');
    });
  }

  test('a notices record that cannot be read never pauses', async () => {
    mkdirSync(join(budgetDir(env), 'notices'), {recursive: true});
    writeFileSync(noticesPath(ROOT, env), '{');
    expect((await run('PreToolUse', T0)).action).toBe('allowNotTold');
  });
});

// ---------------------------------------------------------------------------
// Modes (B10)
// ---------------------------------------------------------------------------

describe('modes', () => {
  test('mode off: one knob read, nothing measured, nothing written, on both events', async () => {
    knobs = {...knobs, mode: 'off'};
    for (const event of ['PreToolUse', 'PostToolBatch'] as const) {
      const result = await run(event, T0);
      expect(result).toMatchObject({action: null, exitCode: 0, stdout: ''});
    }
    expect(knobReads).toBe(2);
    expect(measured).toBe(0);
    expect(existsSync(join(dir, 'state'))).toBe(false);
  });

  test('mode off through the real knob reader: the repo config says off', async () => {
    writeFileSync(
      join(dir, 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {thread: {budget: {mode: 'off'}}}}),
    );
    const home = join(dir, 'home');
    mkdirSync(home);
    const result = await budgetHook(
      {
        env: {...env, HOME: home, XDG_CONFIG_HOME: join(home, '.config')},
        nowMs: T0,
        stdin: payload('PreToolUse', {command: 'ls'}),
      },
      {
        measure: () => {
          measured += 1;
          return Promise.resolve(over());
        },
      },
    );
    expect(result.exitCode).toBe(0);
    expect(measured).toBe(0);
    expect(existsSync(join(dir, 'state'))).toBe(false);
  });

  test('mode notify: PreToolUse never pauses and reads nothing', async () => {
    knobs = {...knobs, mode: 'notify'};
    told(T0 - 60 * MIN);
    const result = await run('PreToolUse', T0);
    expect(result).toMatchObject({action: null, exitCode: 0});
    expect(measured).toBe(0);
  });

  test('cached: a second call within recheckSeconds does not measure', async () => {
    verdict = over({spentUsd: 10});
    await run('PreToolUse', T0);
    await run('PreToolUse', T0 + 30_000);
    expect(measured).toBe(1);
    await run('PreToolUse', T0 + 61_000);
    expect(measured).toBe(2);
    const state = readdirSync(join(budgetDir(env), 'brake'));
    expect(state).toEqual([`${SESSION}.json`]);
  });

  test('no session id, or another event: nothing at all', async () => {
    const none = await budgetHook(
      {env, nowMs: T0, stdin: JSON.stringify({hook_event_name: 'PreToolUse'})},
      deps(),
    );
    expect(none).toMatchObject({action: null, exitCode: 0});
    const stop = await budgetHook(
      {
        env,
        nowMs: T0,
        stdin: JSON.stringify({hook_event_name: 'Stop', session_id: SESSION}),
      },
      deps(),
    );
    expect(stop).toMatchObject({action: null, exitCode: 0});
    expect(knobReads).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The /budget guard on the real transcript shape
// ---------------------------------------------------------------------------

describe('the /budget guard reads a real skill invocation', () => {
  // The shape Claude Code wrote for a typed /conductor on 2026-11-18
  // (home-base transcript 01154960…, lines 14 and 15): the command record with
  // <command-message> BEFORE <command-name>, then the skill's expansion as an
  // isMeta user record whose content is an array.
  function invocation(command: string): string {
    return [
      {
        isSidechain: false,
        message: {
          content: `<command-message>${command}</command-message>\n<command-name>/${command}</command-name>\n<command-args>approve B101</command-args>`,
          role: 'user',
        },
        timestamp: '2026-12-05T12:00:00.000Z',
        type: 'user',
      },
      {
        isMeta: true,
        isSidechain: false,
        message: {
          content: [
            {
              text: `Base directory for this skill: /Users/x/.claude/skills/${command}\n\n# ${command}`,
              type: 'text',
            },
          ],
          role: 'user',
        },
        timestamp: '2026-12-05T12:00:00.100Z',
        type: 'user',
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n');
  }

  test('a typed /budget with its skill expansion after it passes', () => {
    writeFileSync(transcript, `${invocation('budget')}\n`);
    expect(latestTypedLine(transcript)).toEqual({kind: 'budget'});
  });

  test('negative control: the same shape for /conductor refuses', () => {
    writeFileSync(transcript, `${invocation('conductor')}\n`);
    expect(latestTypedLine(transcript)).toEqual({
      kind: 'other',
      text: '/conductor',
    });
  });
});

// ---------------------------------------------------------------------------
// home-base-5igc3.41: the weekly budget's heads-ups and brake
// ---------------------------------------------------------------------------

describe('the weekly budget (home-base-5igc3.41)', () => {
  const WEEK_A = '2026-12-01T00:00:00.000Z';
  const WEEK_B = '2026-12-08T00:00:00.000Z';

  /** Under the lifetime budget, over a $100 weekly budget in `weekStart`. */
  function overWeekly(weekStart = WEEK_A): BudgetVerdict {
    return over({
      spentUsd: 120,
      weekly: {
        budgetAtLeast: [],
        budgetUsd: 100,
        spentAtLeast: [],
        spentUsd: 110,
        weekStart,
      },
    });
  }

  beforeEach(() => {
    knobs = {...knobs, weeklyUsd: 100};
  });

  test('the weekly heads-up fires once per level and week, in its own file', async () => {
    verdict = overWeekly();
    const first = await run('PostToolBatch', T0);
    expect(first.notice).toBe('full');
    expect(first.stdout).toContain(
      'has spent $110.00 this usage week, of its $100.00 weekly usage budget (110 %)',
    );
    expect(first.stdout).toContain('This chain has reached its weekly budget.');
    // The lifetime record is untouched; the weekly one is its own file.
    expect(existsSync(noticesPath(ROOT, env))).toBe(false);
    expect(existsSync(noticesPath(ROOT, env, 'weekly'))).toBe(true);
    const again = await run('PostToolBatch', T0 + 2 * MIN);
    expect(again.notice).toBeNull();
    // A new week: told again.
    verdict = overWeekly(WEEK_B);
    const nextWeek = await run('PostToolBatch', T0 + 4 * MIN);
    expect(nextWeek.notice).toBe('full');
  });

  test('enforce: weekly 100 % pauses like the lifetime one, after the told wait', async () => {
    verdict = overWeekly();
    await run('PostToolBatch', T0);
    const early = await run('PreToolUse', T0 + 5 * MIN);
    expect(early.action).toBe('allowNotTold');
    const late = await run('PreToolUse', T0 + 16 * MIN);
    expect(late.action).toBe('deny');
    expect(late.exitCode).toBe(2);
    expect(late.stderr).toContain(
      'has spent $110.00 this usage week of its $100.00 weekly budget',
    );
  });

  test('a weekly 100 % told in another week does not pause', async () => {
    verdict = overWeekly(WEEK_A);
    await run('PostToolBatch', T0);
    // The verdict moves to the next week; its 100 % was never told there.
    verdict = overWeekly(WEEK_B);
    const late = await run('PreToolUse', T0 + 16 * MIN);
    expect(late.action).toBe('allowNotTold');
  });

  test('notify: the weekly heads-up is sent, nothing is paused', async () => {
    knobs = {...knobs, mode: 'notify'};
    verdict = overWeekly();
    const sent = await run('PostToolBatch', T0);
    expect(sent.notice).toBe('full');
    // home-base-5igc3.92 D4: the beta text, its spend sentence naming the week.
    expect(contextOf(sent.stdout).additionalContext).toBe(
      notifyText(
        'This chain has used $110.00 of budgeted usage this usage week.',
      ),
    );
    expect(sent.stdout).not.toContain('will pause');
    const late = await run('PreToolUse', T0 + 16 * MIN);
    expect(late.action).toBeNull();
    expect(late.exitCode).toBe(0);
  });
});
