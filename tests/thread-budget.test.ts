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
} from '../src/thread/budget-command';
import {
  costCacheDir,
  priceFileIncremental,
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
} from '../src/thread/budget-ledger';
import {resolveThreadConfig} from '../src/thread/config';
import {findTranscript} from '../src/thread/facts';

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

function contextOf(
  readers: BudgetChainReaders,
  overrides: Partial<BudgetContext['config']> = {},
): BudgetContext {
  return {
    config: {...resolveBudgetConfig([], []), ...overrides},
    env,
    graceMinutes: 30,
    nowMs: NOW,
    readers,
  };
}

async function sessionCostOf(files: string[]): Promise<number> {
  const requests = new Map<string, CostRequest>();
  for (const file of files) await readTranscriptRequests(file, requests);
  return estimateCost(requests.values()).pricedUsd;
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
      mode: 'enforce',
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
