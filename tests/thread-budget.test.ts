/**
 * The chain budget (home-base-5pvrz.3, epic home-base-5pvrz B1 to B10).
 * Every test points JUSTIN_THREADS_STATE_DIR and the transcripts root at a
 * temp dir: nothing here reads or writes the real ledgers.
 */
import type {BudgetChainReaders} from '../src/thread/budget-chain';
import type {BudgetContext} from '../src/thread/budget-command';
import type {ChainBeadRead} from '../src/thread/handoff-chain';
import type {IndexedSession} from '../src/thread/session-index';

import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {PLAIN_STYLE} from '../src/cli-style';
import {
  type CostRequest,
  estimateCost,
  priceTableHash,
  readTranscriptRequests,
  subagentTranscriptPaths,
} from '../src/session-cost';
import {measureChainSpend} from '../src/thread/budget-chain';
import {
  budgetStatusJson,
  gatherBudgetStatus,
  pushText,
  renderBudgetBrief,
  renderBudgetStatus,
  runBudgetApprove,
  runBudgetAsk,
  runBudgetDeny,
  runBudgetGrant,
  WEEK_SHARE_LABEL,
  weekShareOf,
  weekShareText,
} from '../src/thread/budget-command';
import {
  costCacheDir,
  priceFileIncremental,
  sessionCachePath,
  totalsOf,
} from '../src/thread/budget-cost-cache';
import {resolveBudgetConfig} from '../src/thread/budget-knob';
import {
  asksLedgerPath,
  budgetOfChain,
  grantsLedgerPath,
  nextAskId,
  readAsksLedger,
  readGrantsLedger,
  weeklyGrantsLedgerPath,
} from '../src/thread/budget-ledger';
import {resolveThreadConfig} from '../src/thread/config';
import {QUOTA_DEFAULTS} from '../src/thread/defaults';
import {findTranscript} from '../src/thread/facts';
import {weekSpendOf} from '../src/thread/quota-spend';

const NOW = Date.parse('2026-12-05T12:00:00Z');

let root: string;
let env: Record<string, string | undefined>;
let projects: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'thread-budget-'));
  projects = join(root, 'projects');
  mkdirSync(join(projects, 'proj'), {recursive: true});
  env = {
    CLAUDE_CODE_SESSION_ID: '',
    HOME: root,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(root, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: projects,
    XDG_CONFIG_HOME: join(root, 'config'),
  };
});

afterEach(() => {
  rmSync(root, {force: true, recursive: true});
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** opus-4-6: $5 input, $25 output per million: 1000 in + 1000 out = $0.03. */
function assistant(
  requestId: string,
  options: {at?: string; model?: string; output?: number} = {},
): string {
  return `${JSON.stringify({
    message: {
      id: `msg-${requestId}`,
      model: options.model ?? 'claude-opus-4-6',
      usage: {input_tokens: 1000, output_tokens: options.output ?? 1000},
    },
    requestId,
    timestamp: options.at ?? '2026-12-05T11:00:00Z',
    type: 'assistant',
  })}\n`;
}

function typed(text: string, at = '2026-12-05T11:50:00Z'): string {
  return `${JSON.stringify({
    message: {content: text, role: 'user'},
    timestamp: at,
    type: 'user',
  })}\n`;
}

function slashBudget(args: string, at = '2026-12-05T11:55:00Z'): string {
  return typed(
    `<command-message>budget</command-message>\n<command-name>/budget</command-name>\n<command-args>${args}</command-args>`,
    at,
  );
}

function mainPath(sessionId: string): string {
  return join(projects, 'proj', `${sessionId}.jsonl`);
}

function writeMain(sessionId: string, text: string): string {
  const path = mainPath(sessionId);
  writeFileSync(path, text);
  return path;
}

function writeSubagent(sessionId: string, name: string, text: string): string {
  const dir = join(projects, 'proj', sessionId, 'subagents');
  mkdirSync(dir, {recursive: true});
  const path = join(dir, `agent-${name}.jsonl`);
  writeFileSync(path, text);
  return path;
}

interface FakeBead {
  labels: string[];
  sessionId: string;
  title: string;
}

/** Readers over fake beads and a fake sessions index; real transcripts. */
function readersOf(beads: Record<string, FakeBead>): BudgetChainReaders {
  const sessions: IndexedSession[] = Object.entries(beads).map(
    ([beadId, bead]) => ({
      newestAt: '2026-12-05T10:00:00Z',
      sessionId: bead.sessionId,
      sightings: [
        {
          at: '2026-12-05T10:00:00Z',
          beadId,
          beadsDir: join(root, 'repo', '.beads'),
          branch: 'main',
          checkoutPath: join(root, 'repo'),
          event: 'created',
          repo: 'repo',
          sessionId: bead.sessionId,
        },
      ],
    }),
  );
  return {
    cacheDir: costCacheDir(env),
    findTranscript: (sessionId) => findTranscript(sessionId, env),
    listSubagents: subagentTranscriptPaths,
    readIndex: () => ({
      corrupt: [],
      kind: 'read',
      path: join(root, 'state', 'sessions.jsonl'),
      sessions,
    }),
    showBead: (beadId): ChainBeadRead => {
      const bead = beads[beadId];
      return bead == null
        ? {kind: 'notFound', reason: `no ${beadId}`}
        : {
            kind: 'found',
            labels: [`sid:${bead.sessionId}`, ...bead.labels],
            title: bead.title,
          };
    },
  };
}

/** A two-session chain: hb-a (root) handed off to hb-b. */
function twoSessionChain(extra: string[] = []): Record<string, FakeBead> {
  return {
    'hb-a': {
      labels: ['continued-by:hb-b', ...extra],
      sessionId: 'sid-a',
      title: 'Build the budget',
    },
    'hb-b': {labels: ['continues:hb-a'], sessionId: 'sid-b', title: 'cont'},
  };
}

/** The usage week of the tests: it resets at 2026-12-08T00:00Z. */
const WEEK_RESET = Date.parse('2026-12-08T00:00:00Z');
const WEEK_START = WEEK_RESET - 7 * 24 * 60 * 60_000;

function contextOf(
  readers: BudgetChainReaders,
  overrides: Partial<BudgetContext['config']> = {},
  extra: Partial<Pick<BudgetContext, 'readWeek' | 'terminal'>> = {},
): BudgetContext {
  return {
    config: {...resolveBudgetConfig([], []), ...overrides},
    dollarsPerWeekPercent: QUOTA_DEFAULTS.dollarsPerWeekPercent,
    env,
    graceMinutes: 30,
    nowMs: NOW,
    readWeek: () => ({
      kind: 'ok',
      readingAt: '2026-12-05T11:00:00Z',
      readingPct: 40,
      resetMs: WEEK_RESET,
      source: 'live.json',
      startMs: WEEK_START,
    }),
    readers,
    terminal: false,
    ...extra,
  };
}

async function sessionCostOf(files: string[]): Promise<number> {
  const requests = new Map<string, CostRequest>();
  for (const file of files) await readTranscriptRequests(file, requests);
  return estimateCost(requests.values()).pricedUsd;
}

/** The spend quota's own path: session-cost.ts reads, quota-spend.ts converts. */
async function quotaWeekPercentOf(files: string[]): Promise<number> {
  const requests = new Map<string, CostRequest>();
  for (const file of files) await readTranscriptRequests(file, requests);
  const spend = weekSpendOf(
    estimateCost(requests.values()),
    QUOTA_DEFAULTS.dollarsPerWeekPercent,
  );
  if (spend.kind !== 'known') throw new Error(spend.reason);
  return spend.weekPercent;
}

/** One request whose main turn is `main` and whose advisor call is fable. */
function withAdvisor(requestId: string): string {
  return `${JSON.stringify({
    message: {
      id: `msg-${requestId}`,
      model: 'claude-opus-4-6',
      usage: {
        input_tokens: 1000,
        iterations: [
          {input_tokens: 1000, output_tokens: 1000, type: 'message'},
          {
            input_tokens: 1000,
            model: 'claude-fable-5',
            output_tokens: 1000,
            type: 'advisor_message',
          },
        ],
        output_tokens: 1000,
      },
    },
    requestId,
    timestamp: '2026-12-05T11:00:00Z',
    type: 'assistant',
  })}\n`;
}

// ---------------------------------------------------------------------------
// B2: chain spend
// ---------------------------------------------------------------------------

describe('chain spend (B1, B2)', () => {
  test('two sessions and a subagent, priced as session-cost.ts prices them', async () => {
    const a = writeMain(
      'sid-a',
      assistant('r1') + assistant('r2', {output: 500}) + assistant('r2'),
    );
    const sub = writeSubagent('sid-a', 'x1', assistant('s1') + assistant('s2'));
    const b = writeMain('sid-b', assistant('r3'));
    const read = measureChainSpend('hb-b', readersOf(twoSessionChain()));
    if (read.kind !== 'chain') throw new Error(read.reason);
    expect(read.root).toBe('hb-a');
    expect(read.members.map((member) => member.sessionId)).toEqual([
      'sid-b',
      'sid-a',
    ]);
    // r1, r2 (most output kept), s1, s2, r3: five requests of $0.03.
    expect(read.usd).toBeCloseTo(0.15, 10);
    expect(read.usd).toBeCloseTo(await sessionCostOf([a, sub, b]), 10);
    expect(read.incomplete).toEqual([]);
    expect(read.title).toBe('Build the budget');
    expect(read.isMayor).toBe(false);
  });

  test('a model with no list price makes the figure "at least"', () => {
    writeMain(
      'sid-a',
      assistant('r1') + assistant('r2', {model: 'claude-x-9'}),
    );
    writeMain('sid-b', '');
    const read = measureChainSpend('hb-a', readersOf(twoSessionChain()));
    if (read.kind !== 'chain') throw new Error(read.reason);
    expect(read.usd).toBeCloseTo(0.03, 10);
    expect(read.incomplete.join('\n')).toContain(
      'no list price for claude-x-9',
    );
  });

  test('a member with no transcript makes the figure "at least"', () => {
    writeMain('sid-a', assistant('r1'));
    const read = measureChainSpend('hb-a', readersOf(twoSessionChain()));
    if (read.kind !== 'chain') throw new Error(read.reason);
    expect(read.incomplete.join('\n')).toContain('sid-b: no transcript');
  });

  test('a member labelled session-role:mayor makes a mayor chain', () => {
    writeMain('sid-a', assistant('r1'));
    writeMain('sid-b', '');
    const read = measureChainSpend(
      'hb-a',
      readersOf(twoSessionChain(['session-role:mayor'])),
    );
    expect(read.kind === 'chain' && read.isMayor).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// B9: the incremental cache
// ---------------------------------------------------------------------------

describe('incremental pricing (B9)', () => {
  test('a warm read prices only the new bytes and equals a cold read to the cent', async () => {
    const path = writeMain(
      'sid-a',
      assistant('r1') + assistant('r2', {output: 100}),
    );
    const first = priceFileIncremental(path, null);
    expect(first.mode).toBe('cold');
    const appended =
      assistant('r2', {output: 2000}) + // A later copy of the last request.
      assistant('r3') +
      assistant('r4', {output: 3000});
    appendFileSync(path, appended);
    const warm = priceFileIncremental(path, first.state);
    expect(warm.mode).toBe('warm');
    expect(warm.bytesPriced).toBe(Buffer.byteLength(appended));
    const cold = priceFileIncremental(path, null);
    expect(totalsOf(warm.state)).toEqual(totalsOf(cold.state));
    expect(totalsOf(warm.state).pricedUsd).toBeCloseTo(
      await sessionCostOf([path]),
      10,
    );
    // r1 0.03, r2 with 2000 out 0.055, r3 0.03, r4 with 3000 out 0.08.
    expect(totalsOf(warm.state).pricedUsd).toBeCloseTo(0.195, 10);
    expect(totalsOf(warm.state).requests).toBe(4);
    const again = priceFileIncremental(path, warm.state);
    expect(again.mode).toBe('unchanged');
    expect(again.bytesPriced).toBe(0);
  });

  test('a torn last line waits for the next read', () => {
    const path = writeMain('sid-a', assistant('r1'));
    const whole = assistant('r2');
    appendFileSync(path, whole.slice(0, 40));
    const first = priceFileIncremental(path, null);
    expect(totalsOf(first.state).requests).toBe(1);
    expect(first.state.unparseableLines).toBe(0);
    appendFileSync(path, whole.slice(40));
    const second = priceFileIncremental(path, first.state);
    expect(totalsOf(second.state).requests).toBe(2);
  });

  test('a file that shrank, or whose first bytes changed, is read whole', () => {
    const path = writeMain('sid-a', assistant('r1') + assistant('r2'));
    const first = priceFileIncremental(path, null);
    writeFileSync(path, assistant('r9'));
    const shrunk = priceFileIncremental(path, first.state);
    expect(shrunk.mode).toBe('cold');
    expect(shrunk.restartReason).toContain('shrank');
    expect(totalsOf(shrunk.state).requests).toBe(1);
    writeFileSync(path, assistant('q1') + assistant('q2') + assistant('q3'));
    const changed = priceFileIncremental(path, shrunk.state);
    expect(changed.restartReason).toBe('its first bytes changed');
    expect(totalsOf(changed.state).requests).toBe(3);
  });

  test('the session cache carries the state between runs', () => {
    const path = writeMain('sid-a', assistant('r1'));
    writeMain('sid-b', '');
    const readers = readersOf(twoSessionChain());
    measureChainSpend('hb-a', readers);
    appendFileSync(path, assistant('r2'));
    const second = measureChainSpend('hb-a', readers);
    if (second.kind !== 'chain') throw new Error(second.reason);
    const member = second.members.find((one) => one.sessionId === 'sid-a');
    expect(member?.spend.modes).toEqual({cold: 0, unchanged: 0, warm: 1});
    expect(member?.spend.bytesPriced).toBe(Buffer.byteLength(assistant('r2')));
    expect(second.usd).toBeCloseTo(0.06, 10);
  });
});

// ---------------------------------------------------------------------------
// B3: budget, B10: the knob
// ---------------------------------------------------------------------------

describe('budget and knob (B3, B10)', () => {
  test('the knob defaults to notify, 200, 200, 75 and names a bad value', () => {
    const problems: string[] = [];
    const config = resolveBudgetConfig(
      [{name: 'user', section: {defaultUsd: -5, mode: 'loud'}}],
      problems,
    );
    expect(config).toMatchObject({
      defaultUsd: 200,
      mayorDefaultUsd: 200,
      mode: 'notify',
      warnPercent: 75,
    });
    expect(problems.join('\n')).toContain('budget.mode in the user config');
    expect(problems.join('\n')).toContain('budget.defaultUsd in the user');
    const project = join(root, 'project');
    mkdirSync(project, {recursive: true});
    writeFileSync(
      join(project, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {thread: {budget: {defaultUsd: 50, mode: 'off'}}},
      }),
    );
    expect(resolveThreadConfig({cwd: project, env}).budget).toMatchObject({
      defaultUsd: 50,
      defaultUsdSource: 'project',
      mode: 'off',
    });
  });

  test('budget = default (or mayor default) + grants for the chain root', () => {
    mkdirSync(join(root, 'state', 'budget'), {recursive: true});
    writeFileSync(
      grantsLedgerPath(env),
      [
        {
          askId: 'B101',
          at: 'x',
          bySessionId: null,
          chainRoot: 'hb-a',
          note: null,
          usd: 50,
        },
        {
          askId: null,
          at: 'x',
          bySessionId: null,
          chainRoot: 'hb-z',
          note: null,
          usd: 999,
        },
        {
          askId: null,
          at: 'x',
          bySessionId: null,
          chainRoot: 'hb-a',
          note: 'n',
          usd: 25,
        },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    );
    const grants = readGrantsLedger(env);
    const plain = budgetOfChain({
      chainRoot: 'hb-a',
      defaultUsd: 200,
      grants,
      isMayor: false,
      mayorDefaultUsd: 300,
    });
    expect(plain.usd).toBe(275);
    expect(plain.atLeast).toEqual([]);
    expect(
      budgetOfChain({
        chainRoot: 'hb-a',
        defaultUsd: 200,
        grants,
        isMayor: true,
        mayorDefaultUsd: 300,
      }).usd,
    ).toBe(375);
  });

  test('a malformed grant line is reported with its number and makes the budget "at least"', () => {
    mkdirSync(join(root, 'state', 'budget'), {recursive: true});
    writeFileSync(grantsLedgerPath(env), '{"chainRoot":"hb-a","usd":\n');
    const grants = readGrantsLedger(env);
    expect(grants.kind === 'read' && grants.malformed[0]?.lineNumber).toBe(1);
    const budget = budgetOfChain({
      chainRoot: 'hb-a',
      defaultUsd: 200,
      grants,
      isMayor: false,
      mayorDefaultUsd: 200,
    });
    expect(budget.atLeast.join('\n')).toContain('line 1 names this chain');
  });
});

// ---------------------------------------------------------------------------
// B5: ask
// ---------------------------------------------------------------------------

describe('ask (B5)', () => {
  test('two asks get two ids from B101, under the lock, and print the push text', () => {
    writeMain('sid-b', assistant('r1'));
    writeMain('sid-a', '');
    env.CLAUDE_CODE_SESSION_ID = 'sid-b';
    const context = contextOf(readersOf(twoSessionChain()));
    const first = runBudgetAsk(context, {usd: '150', why: 'Finish the brake.'});
    const second = runBudgetAsk(context, {usd: '20', why: 'Docs.'});
    expect(first.exitCode).toBe(0);
    expect(second.exitCode).toBe(0);
    const read = readAsksLedger(env);
    if (read.kind !== 'read') throw new Error('not read');
    expect(read.entries.map((entry) => entry.line.id)).toEqual([
      'B101',
      'B102',
    ]);
    expect(read.entries[0]?.line).toMatchObject({
      budgetUsd: 200,
      chainRoot: 'hb-a',
      sessionBeadId: 'hb-b',
      sessionId: 'sid-b',
      spentAtLeast: false,
      usd: 150,
    });
    expect(first.text).toContain('/budget approve B101 or /budget deny B101');
    expect(first.text).toContain('PushNotification');
    expect(existsSync(join(root, 'state', 'budget', 'ledger.lock'))).toBe(
      false,
    );
  });

  test('the next id skips every B id in the file, malformed lines included', () => {
    expect(nextAskId('')).toBe('B101');
    expect(nextAskId('{"id":"B150", broken\n{"kind":"ask","id":"B120"}')).toBe(
      'B151',
    );
  });

  test('the push text stands alone', () => {
    const text = pushText({
      ask: {
        at: 'x',
        budgetUsd: 200,
        chainRoot: 'hb-a',
        id: 'B101',
        kind: 'ask',
        sessionBeadId: 'hb-b',
        sessionId: 'sid-b',
        spentAtLeast: false,
        spentUsd: 183.5,
        usd: 150,
        why: 'Finish the brake.',
      },
      repo: 'home-base',
      title: 'Build the budget',
    });
    expect(text).toBe(
      'Budget ask B101: the home-base session chain "Build the budget" (hb-a) has spent $183.50 of its $200.00 budget and asks for $150.00 more. Why: Finish the brake. Answer with /budget approve B101 or /budget deny B101.',
    );
  });

  test('refuses a bad --usd or an empty --why (exit 2), no chain (exit 1), mode off (exit 3), writing nothing', () => {
    env.CLAUDE_CODE_SESSION_ID = 'sid-nobody';
    const context = contextOf(readersOf(twoSessionChain()));
    expect(runBudgetAsk(context, {usd: '0', why: 'x'}).exitCode).toBe(2);
    expect(runBudgetAsk(context, {usd: '', why: 'x'}).exitCode).toBe(2);
    expect(runBudgetAsk(context, {usd: '5', why: '  '}).exitCode).toBe(2);
    const none = runBudgetAsk(context, {usd: '5', why: 'x'});
    expect(none.exitCode).toBe(1);
    expect(none.text).toContain('not in the sessions index');
    const off = contextOf(readersOf(twoSessionChain()), {mode: 'off'});
    expect(runBudgetAsk(off, {usd: '5', why: 'x'}).exitCode).toBe(3);
    expect(existsSync(asksLedgerPath(env))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// B6: approve, deny, grant behind the /budget guard
// ---------------------------------------------------------------------------

describe('approve, deny and grant (B6)', () => {
  function fileAsk(): BudgetContext {
    writeMain('sid-b', assistant('r1'));
    writeMain('sid-a', '');
    env.CLAUDE_CODE_SESSION_ID = 'sid-b';
    const context = contextOf(readersOf(twoSessionChain()));
    expect(runBudgetAsk(context, {usd: '150', why: 'More.'}).exitCode).toBe(0);
    // Justin's own session, where he types /budget.
    env.CLAUDE_CODE_SESSION_ID = 'sid-justin';
    return context;
  }

  test('refuse (exit 3, nothing written) unless the latest typed line is /budget', () => {
    const context = fileAsk();
    writeMain('sid-justin', slashBudget('approve B101') + typed('hello'));
    const before = readFileSync(asksLedgerPath(env), 'utf8');
    for (const outcome of [
      runBudgetApprove(context, {id: 'B101', usd: null}),
      runBudgetDeny(context, {id: 'B101'}),
      runBudgetGrant(context, {note: null, target: 'hb-a', usd: '10'}),
    ]) {
      expect(outcome.exitCode).toBe(3);
      expect(outcome.text).toContain('is not /budget');
    }
    expect(readFileSync(asksLedgerPath(env), 'utf8')).toBe(before);
    expect(existsSync(grantsLedgerPath(env))).toBe(false);
  });

  test('passes with /budget as the latest typed line; approve writes the decision and the grant once', () => {
    const context = fileAsk();
    writeMain(
      'sid-justin',
      typed('hello') +
        slashBudget('approve B101') +
        // The skill's expansion is meta: not a typed line.
        `${JSON.stringify({isMeta: true, message: {content: 'Base directory…', role: 'user'}, type: 'user'})}\n`,
    );
    const approved = runBudgetApprove(context, {id: 'B101', usd: '120'});
    expect(approved.exitCode).toBe(0);
    const grants = readGrantsLedger(env);
    expect(grants.kind === 'read' && grants.entries.map((e) => e.line)).toEqual(
      [
        {
          askId: 'B101',
          at: new Date(NOW).toISOString(),
          bySessionId: 'sid-justin',
          chainRoot: 'hb-a',
          note: null,
          usd: 120,
        },
      ],
    );
    expect(runBudgetApprove(context, {id: 'B101', usd: null}).exitCode).toBe(2);
    expect(runBudgetDeny(context, {id: 'B101'}).exitCode).toBe(2);
    expect(runBudgetApprove(context, {id: 'B999', usd: null}).exitCode).toBe(2);
    const granted = runBudgetGrant(context, {
      note: 'more',
      target: 'sid-b',
      usd: '30',
    });
    expect(granted.exitCode).toBe(0);
    expect(granted.text).toContain('chain hb-a');
  });

  test('a /budget typed while the session was busy (a queued prompt) passes', () => {
    const context = fileAsk();
    writeMain(
      'sid-justin',
      typed('hello') +
        `${JSON.stringify({attachment: {commandMode: 'prompt', prompt: '/budget deny B101', type: 'queued_command'}, timestamp: '2026-12-05T11:58:00Z', type: 'attachment'})}\n`,
    );
    expect(runBudgetDeny(context, {id: 'B101'}).exitCode).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// B8: status
// ---------------------------------------------------------------------------

describe('status (B8)', () => {
  test('rows, attendance, pending asks, --brief within 6 lines, --json agrees', () => {
    const beads: Record<string, FakeBead> = {};
    for (let n = 0; n < 7; n += 1) {
      beads[`hb-${n}`] = {
        labels: [],
        sessionId: `sid-${n}`,
        title: `Chain ${n}`,
      };
      writeMain(
        `sid-${n}`,
        Array.from({length: n + 1}, (_, i) => assistant(`r${n}-${i}`)).join(
          '',
        ) + (n === 6 ? typed('still here', '2026-12-05T11:45:00Z') : ''),
      );
    }
    env.CLAUDE_CODE_SESSION_ID = 'sid-6';
    const context = contextOf(readersOf(beads), {defaultUsd: 0.1});
    expect(runBudgetAsk(context, {usd: '1', why: 'x'}).exitCode).toBe(0);
    const report = gatherBudgetStatus(context, {days: 1});
    expect(report.chains.map((row) => row.chain.root)).toEqual([
      'hb-6',
      'hb-5',
      'hb-4',
      'hb-3',
      'hb-2',
      'hb-1',
      'hb-0',
    ]);
    const top = report.chains[0];
    expect(top?.percent).toBeCloseTo(210, 6);
    expect(top?.attendance.kind).toBe('attended');
    expect(report.chains[1]?.attendance.kind).toBe('unattended');
    expect(top?.pendingAsks.map((ask) => ask.id)).toEqual(['B101']);
    expect(top?.current).toBe(true);
    const brief = renderBudgetBrief(report).trimEnd().split('\n');
    expect(brief.length).toBeLessThanOrEqual(6);
    expect(brief[0]).toContain('7 chains, 5 at or past 75%, 1 pending ask');
    expect(brief.at(-1)).toContain('+3 more');
    const json = budgetStatusJson(report) as {
      chains: {root: string; spentUsd: number}[];
    };
    expect(json.chains.map((row) => [row.root, row.spentUsd])).toEqual(
      report.chains.map((row) => [row.chain.root, row.chain.usd]),
    );
    const full = renderBudgetStatus(report, PLAIN_STYLE);
    expect(full.exitCode).toBe(0);
    expect(full.text).toContain('yes (Justin typed 15 min ago)');
    expect(full.text).toContain('B101: $1.00 pending');
  });

  test('a malformed ask line is named with its number and exits 1', () => {
    writeMain('sid-0', assistant('r1'));
    mkdirSync(join(root, 'state', 'budget'), {recursive: true});
    writeFileSync(
      asksLedgerPath(env),
      '{"kind":"ask","id":"B101"}\nnot json\n',
    );
    const report = gatherBudgetStatus(
      contextOf(
        readersOf({'hb-0': {labels: [], sessionId: 'sid-0', title: 't'}}),
      ),
      {days: 1},
    );
    expect(report.asks.malformed.map((line) => line.lineNumber)).toEqual([
      1, 2,
    ]);
    const rendered = renderBudgetStatus(report, PLAIN_STYLE);
    expect(rendered.exitCode).toBe(1);
    expect(rendered.text).toContain('asks.jsonl line 2: not JSON');
  });
});

// ---------------------------------------------------------------------------
// home-base-5pvrz.6: each chain's share of the week beside its dollars
// ---------------------------------------------------------------------------

describe('week share (home-base-5pvrz.6)', () => {
  /** opus-4-6 at 1000 in and 1,999,800 out: exactly $50.00, 1.55 % of a week. */
  const BIG = {output: 1_999_800};

  test('the cache keeps dollars by model; a warm read equals a cold one, and a later copy replaces its split', () => {
    const path = writeMain(
      'sid-a',
      assistant('r1') +
        withAdvisor('r2') +
        assistant('r3', {model: 'claude-sonnet-4-6', output: 100}),
    );
    const first = priceFileIncremental(path, null);
    appendFileSync(
      path,
      assistant('r3', {model: 'claude-sonnet-4-6'}) +
        assistant('r4', {model: 'claude-haiku-4-5'}),
    );
    const warm = priceFileIncremental(path, first.state);
    expect(warm.mode).toBe('warm');
    const cold = priceFileIncremental(path, null);
    expect(totalsOf(warm.state)).toEqual(totalsOf(cold.state));
    const byModel = totalsOf(warm.state).pricedUsdByModel;
    expect(Object.keys(byModel).sort()).toEqual([
      'claude-fable-5',
      'claude-haiku-4-5',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
    ]);
    // r1 and r2's main turn on opus; r2's advisor call on fable; r3's later
    // copy (1000 out, not 100) on sonnet; r4 on haiku.
    expect(byModel['claude-opus-4-6']).toBeCloseTo(0.06, 10);
    expect(byModel['claude-fable-5']).toBeCloseTo(0.06, 10);
    expect(byModel['claude-sonnet-4-6']).toBeCloseTo(0.018, 10);
    expect(byModel['claude-haiku-4-5']).toBeCloseTo(0.006, 10);
    expect(
      Object.values(byModel).reduce((sum, usd) => sum + usd, 0),
    ).toBeCloseTo(totalsOf(warm.state).pricedUsd, 10);
  });

  test("status shows each chain's share beside its dollars, converted as the spend quota converts", async () => {
    const a = writeMain('sid-a', assistant('r1', BIG) + withAdvisor('r2'));
    const sub = writeSubagent(
      'sid-a',
      'x1',
      assistant('s1', {model: 'claude-sonnet-4-6'}),
    );
    const b = writeMain('sid-b', assistant('r3', {model: 'claude-haiku-4-5'}));
    env.CLAUDE_CODE_SESSION_ID = 'sid-b';
    const report = gatherBudgetStatus(contextOf(readersOf(twoSessionChain())), {
      days: 1,
    });
    const row = report.chains[0];
    if (row?.weekShare.kind !== 'known') {
      throw new Error(JSON.stringify(row?.weekShare));
    }
    const rates = QUOTA_DEFAULTS.dollarsPerWeekPercent;
    const byHand =
      (50 + 0.03) / rates.opus +
      0.06 / rates.fable +
      0.018 / rates.sonnet +
      0.006 / rates.other;
    expect(row.weekShare.weekPercent).toBeCloseTo(byHand, 10);
    expect(row.weekShare.weekPercent).toBeCloseTo(
      await quotaWeekPercentOf([a, sub, b]),
      10,
    );
    expect(row.weekShare.byFamily.other.usd).toBeCloseTo(0.006, 10);
    expect(weekShareText(row.weekShare)).toBe('1.6%');

    const full = renderBudgetStatus(report, PLAIN_STYLE).text;
    expect(full).toMatch(
      /spent:\s+\$50\.11 of \$200\.00 \(25%\)\n\s+week share:\s+1\.6%\n/,
    );
    expect(full.split(WEEK_SHARE_LABEL).length - 1).toBe(1);
    expect(full).toContain(
      `Week share: ${WEEK_SHARE_LABEL}. Each model's dollars are converted with the spend quota's dollars per 1% of the week: fable $12.90, opus $32.30, sonnet $16.80, other $12.90`,
    );

    const brief = renderBudgetBrief(report).trimEnd().split('\n');
    expect(brief[0]).toEndWith(`; wk = ${WEEK_SHARE_LABEL}`);
    expect(brief[1]).toBe(
      '  25%  $50.11/$200.00  1.6% wk  repo  Build the budget',
    );

    const json = budgetStatusJson(report) as {
      chains: {spentUsdByModel: Record<string, number>; weekShare: unknown}[];
      weekShare: {dollarsPerWeekPercent: unknown; label: string};
    };
    expect(json.weekShare).toEqual({
      dollarsPerWeekPercent: rates,
      label: WEEK_SHARE_LABEL,
    });
    expect(json.chains[0]?.weekShare).toEqual(row.weekShare);
    expect(Object.keys(json.chains[0]?.spentUsdByModel ?? {}).sort()).toEqual([
      'claude-fable-5',
      'claude-haiku-4-5',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
    ]);
  });

  test('"≥" when the dollars are "at least"; "?" with the reason, never 0, when nothing could be converted', () => {
    writeMain(
      'sid-0',
      assistant('r1', BIG) + assistant('r2', {model: 'claude-x-9'}),
    );
    writeMain('sid-1', assistant('r3', {model: 'claude-x-9'}));
    const report = gatherBudgetStatus(
      contextOf(
        readersOf({
          'hb-0': {labels: [], sessionId: 'sid-0', title: 'Part priced'},
          'hb-1': {labels: [], sessionId: 'sid-1', title: 'Nothing priced'},
        }),
      ),
      {days: 1},
    );
    const byRoot = new Map(report.chains.map((row) => [row.chain.root, row]));
    const part = byRoot.get('hb-0')?.weekShare;
    expect(part?.kind).toBe('atLeast');
    expect(part != null && weekShareText(part)).toBe('≥1.5%');
    const none = byRoot.get('hb-1')?.weekShare;
    expect(none?.kind).toBe('unknown');
    expect(none != null && weekShareText(none)).toBe('?');

    const brief = renderBudgetBrief(report);
    expect(brief).toContain('≥$50.00/$200.00  ≥1.5% wk  repo  Part priced');
    expect(brief).toContain('≥$0.00/$200.00  ? wk  repo  Nothing priced');

    const json = budgetStatusJson(report) as {
      chains: {root: string; weekShare: Record<string, unknown>}[];
    };
    const unknown = json.chains.find((row) => row.root === 'hb-1')?.weekShare;
    expect(unknown?.kind).toBe('unknown');
    expect(unknown?.reason).toContain('nothing it spent could be priced: ');
    expect(unknown?.reason).toContain('no list price for claude-x-9');
    expect(unknown).not.toHaveProperty('weekPercent');
    expect(renderBudgetStatus(report, PLAIN_STYLE).text).toMatch(
      /week share:\s+\? \(nothing it spent could be priced: /,
    );
  });

  test('dollars by model that do not add up to the dollars give "?", and a tiny share never reads 0', () => {
    const rates = QUOTA_DEFAULTS.dollarsPerWeekPercent;
    const split = weekShareOf(
      {incomplete: [], usd: 10, usdByModel: {'claude-opus-4-6': 4}},
      rates,
    );
    expect(split).toEqual({
      kind: 'unknown',
      reason:
        'its dollars by model add up to $4.00, not to its $10.00, so they cannot be converted',
    });
    expect(
      weekShareText(
        weekShareOf({incomplete: [], usd: 0, usdByModel: {}}, rates),
      ),
    ).toBe('0%');
    expect(
      weekShareText(
        weekShareOf(
          {incomplete: [], usd: 0.03, usdByModel: {'claude-opus-4-6': 0.03}},
          rates,
        ),
      ),
    ).toBe('<0.01%');
    expect(
      weekShareText(
        weekShareOf(
          {incomplete: [], usd: 16, usdByModel: {'claude-opus-4-6': 16}},
          rates,
        ),
      ),
    ).toBe('0.50%');
  });

  test('a version 1 cache file is neither read nor overwritten', () => {
    const path = writeMain('sid-a', assistant('r1'));
    writeMain('sid-b', '');
    const dir = costCacheDir(env);
    mkdirSync(dir, {recursive: true});
    const v1 = join(dir, 'sid-a.json');
    const old = JSON.stringify({
      files: {
        [path]: {
          bytesRead: Buffer.byteLength(assistant('r1')),
          finalizedRequests: 0,
          finalizedUnpricedParts: 0,
          finalizedUsd: 99,
          head: {bytes: 0, sha1: 'da39a3ee5e6b4b0d3255bfef95601890afd80709'},
          last: null,
          latestAtMs: null,
          lines: 1,
          path,
          unparseableLines: 0,
          unpricedReasons: [],
        },
      },
      version: 1,
    });
    writeFileSync(v1, old);
    const read = measureChainSpend('hb-a', readersOf(twoSessionChain()));
    if (read.kind !== 'chain') throw new Error(read.reason);
    expect(read.usd).toBeCloseTo(0.03, 10);
    expect(
      read.members.find((member) => member.sessionId === 'sid-a')?.spend.modes,
    ).toEqual({cold: 1, unchanged: 0, warm: 0});
    expect(readFileSync(v1, 'utf8')).toBe(old);
    expect(sessionCachePath('sid-a', dir)).toBe(
      join(dir, `sid-a.v3.${priceTableHash()}.json`),
    );
    expect(existsSync(sessionCachePath('sid-a', dir))).toBe(true);
  });

  test('dollars cached under another price table are neither used nor overwritten (home-base-7wt4o)', () => {
    const path = writeMain(
      'sid-a',
      assistant('r1', {model: 'claude-opus-5-6'}),
    );
    writeMain('sid-b', '');
    const {state} = priceFileIncremental(path, null);
    if (state.last == null) throw new Error('expected one request');
    // What an SDK with no price for the model left: the file read to its end,
    // and its one request with no dollars.
    const stale = JSON.stringify({
      files: {
        [path]: {
          ...state,
          last: {...state.last, pricedUsd: 0, unpricedParts: 1, usdByModel: {}},
          unpricedReasons: ['no list price for claude-opus-5-6'],
        },
      },
      version: 3,
    });
    const dir = costCacheDir(env);
    mkdirSync(dir, {recursive: true});
    const olderFiles = [
      // SDK v0.95.x and before: no price table in the name.
      join(dir, 'sid-a.v3.json'),
      join(dir, `sid-a.v3.${priceTableHash({})}.json`),
    ];
    for (const file of olderFiles) writeFileSync(file, stale);

    const read = measureChainSpend('hb-a', readersOf(twoSessionChain()));
    if (read.kind !== 'chain') throw new Error(read.reason);
    expect(read.incomplete).toEqual([]);
    // opus-5-6: 1000 in at $4 and 1000 out at $20 per million.
    expect(read.usd).toBeCloseTo(0.024, 10);
    for (const file of olderFiles) {
      expect(readFileSync(file, 'utf8')).toBe(stale);
    }

    // The next run resumes from the cache this one wrote.
    const again = measureChainSpend('hb-a', readersOf(twoSessionChain()));
    if (again.kind !== 'chain') throw new Error(again.reason);
    expect(again.usd).toBe(read.usd);
    expect(
      again.members.find((member) => member.sessionId === 'sid-a')?.spend.modes,
    ).toEqual({cold: 0, unchanged: 1, warm: 0});
  });
});

// ---------------------------------------------------------------------------
// home-base-5igc3.41: the weekly budget and the terminal path
// ---------------------------------------------------------------------------

describe('weekly budget (home-base-5igc3.41)', () => {
  /** sid-a: one request the minute before the week's start, one at it, one after. */
  function weekChain(): BudgetChainReaders {
    const before = new Date(WEEK_START - 60_000).toISOString();
    const at = new Date(WEEK_START).toISOString();
    writeMain(
      'sid-a',
      assistant('r-before', {at: before}) +
        assistant('r-at', {at}) +
        assistant('r-after'),
    );
    writeMain('sid-b', assistant('r-b'));
    return readersOf(twoSessionChain());
  }

  test('the week counts requests dated at or after its start, cold and warm alike', () => {
    const readers = weekChain();
    const cold = measureChainSpend('hb-a', readers, {weekStartMs: WEEK_START});
    if (cold.kind !== 'chain') throw new Error(cold.reason);
    expect(cold.usd).toBeCloseTo(0.12, 10);
    // r-at, r-after and r-b: the request one minute before the start is out.
    expect(cold.week?.usd).toBeCloseTo(0.09, 10);
    expect(cold.week?.startMs).toBe(WEEK_START);
    expect(cold.week?.incomplete).toEqual([]);
    appendFileSync(mainPath('sid-a'), assistant('r-later'));
    const warm = measureChainSpend('hb-a', readers, {weekStartMs: WEEK_START});
    if (warm.kind !== 'chain') throw new Error(warm.reason);
    expect(
      warm.members.find((member) => member.sessionId === 'sid-a')?.spend.modes,
    ).toEqual({cold: 0, unchanged: 0, warm: 1});
    expect(warm.week?.usd).toBeCloseTo(0.12, 10);
    // A later week start, from the cache alone: nothing is re-read.
    const later = measureChainSpend('hb-a', readers, {
      weekStartMs: Date.parse('2026-12-05T10:30:00Z'),
    });
    if (later.kind !== 'chain') throw new Error(later.reason);
    expect(later.members.every((m) => m.spend.bytesPriced === 0)).toBe(true);
    expect(later.week?.usd).toBeCloseTo(0.09, 10);
    // Without a week start there is no week figure.
    const none = measureChainSpend('hb-a', readers);
    if (none.kind !== 'chain') throw new Error(none.reason);
    expect(none.week).toBeNull();
  });

  test('status: off by default, the week shown, no weekly budget', () => {
    const report = gatherBudgetStatus(
      {...contextOf(weekChain()), nowMs: NOW},
      {days: 1, root: projects},
    );
    expect(report.knob.weeklyUsd).toBeNull();
    const row = report.chains[0];
    expect(row?.weekly).toMatchObject({
      budget: null,
      kind: 'measured',
      percent: null,
    });
    if (row?.weekly.kind !== 'measured') throw new Error('no week');
    expect(row.weekly.spentUsd).toBeCloseTo(0.09, 10);
    const text = renderBudgetStatus(report, PLAIN_STYLE).text;
    expect(text).toContain('this week');
    expect(text).toContain('$0.09 (no weekly budget)');
    // The brief, the mayor's view, is unchanged until a weekly budget is set.
    expect(renderBudgetBrief(report)).not.toContain('this week');
  });

  test('status: a weekly budget plus this week’s weekly grants, not last week’s', () => {
    mkdirSync(join(root, 'state', 'budget'), {recursive: true});
    const grant = (at: string, usd: number): string =>
      `${JSON.stringify({askId: null, at, bySessionId: null, chainRoot: 'hb-a', note: null, usd})}\n`;
    writeFileSync(
      weeklyGrantsLedgerPath(env),
      grant(new Date(WEEK_START - 1000).toISOString(), 1) +
        grant('2026-12-05T09:00:00Z', 0.06),
    );
    const report = gatherBudgetStatus(
      contextOf(weekChain(), {weeklyUsd: 0.06}),
      {days: 1, root: projects},
    );
    const weekly = report.chains[0]?.weekly;
    if (weekly?.kind !== 'measured') throw new Error('no week');
    expect(weekly.budget?.usd).toBeCloseTo(0.12, 10);
    expect(weekly.budget?.grants).toHaveLength(1);
    expect(weekly.percent).toBeCloseTo(75, 6);
    const json = budgetStatusJson(report) as {chains: {weekly: unknown}[]};
    expect(json.chains[0]?.weekly).toMatchObject({kind: 'measured'});
    expect(renderBudgetStatus(report, PLAIN_STYLE).text).toContain(
      'at or past 75% of its weekly budget',
    );
    expect(renderBudgetBrief(report)).toContain('this week $0.09/$0.12 75%');
    expect(renderBudgetBrief(report)).toContain('1 at or past 75%');
  });

  test('status: a week that cannot be read is unknown, never $0', () => {
    const report = gatherBudgetStatus(
      contextOf(
        weekChain(),
        {weeklyUsd: 10},
        {
          readWeek: () => ({kind: 'failed', reason: 'no live.json'}),
        },
      ),
      {days: 1, root: projects},
    );
    expect(report.chains[0]?.weekly).toEqual({
      kind: 'unknown',
      reason: 'no live.json',
    });
    expect(renderBudgetStatus(report, PLAIN_STYLE).text).toContain(
      'unknown (no live.json)',
    );
  });

  test('--weekly with no weekly budget exits 2 and writes nothing', () => {
    writeMain('sid-justin', slashBudget('grant hb-a --usd 5 --weekly'));
    env.CLAUDE_CODE_SESSION_ID = 'sid-justin';
    const outcome = runBudgetGrant(contextOf(weekChain()), {
      note: null,
      target: 'hb-a',
      usd: '5',
      weekly: true,
    });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.text).toContain('no weekly budget is set');
    expect(existsSync(weeklyGrantsLedgerPath(env))).toBe(false);
  });

  test('a weekly grant goes to weekly-grants.jsonl, never grants.jsonl', () => {
    writeMain('sid-justin', slashBudget('grant hb-a --usd 5 --weekly'));
    env.CLAUDE_CODE_SESSION_ID = 'sid-justin';
    const outcome = runBudgetGrant(contextOf(weekChain(), {weeklyUsd: 10}), {
      note: null,
      target: 'hb-a',
      usd: '5',
      weekly: true,
    });
    expect(outcome.exitCode).toBe(0);
    expect(readGrantsLedger(env).kind).toBe('missing');
    expect(readFileSync(weeklyGrantsLedgerPath(env), 'utf8')).toContain(
      '"chainRoot":"hb-a"',
    );
  });
});

describe('the terminal path (home-base-5igc3.41)', () => {
  test('on a terminal, approve runs with no /budget typed; without one it refuses', () => {
    env.CLAUDE_CODE_SESSION_ID = 'sid-b';
    writeMain('sid-a', assistant('r1'));
    writeMain('sid-b', '');
    const readers = readersOf(twoSessionChain());
    expect(
      runBudgetAsk(contextOf(readers), {usd: '50', why: 'More.'}).exitCode,
    ).toBe(0);
    // A plain shell: no session id, nothing typed anywhere.
    env.CLAUDE_CODE_SESSION_ID = '';
    const refused = runBudgetApprove(contextOf(readers), {
      id: 'B101',
      usd: null,
    });
    expect(refused.exitCode).toBe(3);
    expect(refused.text).toContain('this is not a terminal');
    expect(readGrantsLedger(env).kind).toBe('missing');
    const approved = runBudgetApprove(
      contextOf(readers, {}, {terminal: true}),
      {id: 'B101', usd: null},
    );
    expect(approved.exitCode).toBe(0);
    const grants = readGrantsLedger(env);
    if (grants.kind !== 'read') throw new Error(grants.kind);
    expect(grants.entries.map((entry) => entry.line.usd)).toEqual([50]);
  });
});
