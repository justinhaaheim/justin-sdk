#!/usr/bin/env bun
/**
 * The LIVE TEST of the chain budget's heads-ups and brake (home-base-5pvrz.4,
 * acceptance criterion 7). It drives `thread budget hook` with real PreToolUse
 * and PostToolBatch payloads for a real, finished session chain: the real
 * sessions index (a copy), the real transcripts and bead exports, the real
 * pricing. Only the knobs are set here (defaultUsd placed around the chain's
 * real spend, mode enforce) and the clock is moved forward, so the whole cycle
 * runs in seconds: the 75 % heads-up, the 100 % heads-up, a call allowed
 * because the chain was told under 15 minutes ago, a denied call, an allowed
 * `thread budget ask`, the ask filed, an approve with the /budget guard
 * satisfied by a fixture transcript, and the next call allowed.
 *
 * It starts no Claude session and spends no tokens. It writes ONLY under
 * JUSTIN_THREADS_STATE_DIR, and refuses to run when that is unset or is the
 * real threads state dir.
 *
 *   JUSTIN_THREADS_STATE_DIR=<scratch> bun run live:budget-brake \
 *     --session <a session id of a finished non-mayor chain> \
 *     [--mayor-session <a session id of the mayor chain>]
 *
 * The scratch dir must hold a copy of the real sessions.jsonl.
 */

import type {BudgetContext} from '../src/thread/budget-command';

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {budgetHook} from '../src/thread/budget-brake';
import {budgetBrakeStatePath} from '../src/thread/budget-brake-state';
import {realBudgetChainReaders} from '../src/thread/budget-chain';
import {runBudgetApprove, runBudgetAsk} from '../src/thread/budget-command';
import {costCacheDir} from '../src/thread/budget-cost-cache';
import {QUOTA_DEFAULTS} from '../src/thread/defaults';
import {resolveThreadsStateDir} from '../src/thread/status-file';

function arg(name: string): string | null {
  const at = process.argv.indexOf(name);
  return at === -1 ? null : (process.argv[at + 1] ?? null);
}

if (process.argv.includes('--help')) {
  process.stdout.write(
    'live-budget-brake: drive `thread budget hook` through a full heads-up, pause and grant cycle for a real finished chain, writing only under JUSTIN_THREADS_STATE_DIR.\n\n  --session <id>         a session of a finished non-mayor chain (required)\n  --mayor-session <id>   a session of the mayor chain (optional)\n',
  );
  process.exit(0);
}

const scratch = process.env.JUSTIN_THREADS_STATE_DIR ?? '';
const real = resolveThreadsStateDir({});
if (scratch === '' || scratch === real) {
  process.stderr.write(
    `live-budget-brake: set JUSTIN_THREADS_STATE_DIR to a scratch dir (not ${real}); nothing was run.\n`,
  );
  process.exit(2);
}
if (!existsSync(join(scratch, 'sessions.jsonl'))) {
  process.stderr.write(
    `live-budget-brake: ${scratch}/sessions.jsonl is missing; copy the real one there first.\n`,
  );
  process.exit(2);
}
const sessionId = arg('--session');
if (sessionId == null) {
  process.stderr.write('live-budget-brake: --session <id> is required.\n');
  process.exit(2);
}
const mayorSession = arg('--mayor-session');

const env: Record<string, string> = {
  CLAUDE_PROJECT_DIR: process.cwd(),
  HOME: process.env.HOME ?? '',
  JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
  JUSTIN_SDK_CONTINUES: '',
  JUSTIN_SDK_SPAWNED_BY_SESSION: '',
  JUSTIN_THREADS_STATE_DIR: scratch,
  PATH: process.env.PATH ?? '',
};

const start = Date.now();
let defaultUsd = 1e9;
const knobs = () =>
  Promise.resolve({
    attendedGraceMinutes: 30,
    defaultUsd,
    mayorDefaultUsd: defaultUsd,
    mode: 'enforce' as const,
    recheckSeconds: 60,
    warnPercent: 75,
  });

function payload(
  sid: string,
  event: 'PostToolBatch' | 'PreToolUse',
  call: {command?: string; tool?: string} = {command: 'ls'},
): string {
  return JSON.stringify({
    cwd: process.cwd(),
    hook_event_name: event,
    session_id: sid,
    tool_input: call.command == null ? {} : {command: call.command},
    tool_name: call.tool ?? 'Bash',
    transcript_path: null,
  });
}

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

async function step(
  label: string,
  sid: string,
  event: 'PostToolBatch' | 'PreToolUse',
  atMinutes: number,
  call?: {command?: string; tool?: string},
) {
  const began = performance.now();
  const result = await budgetHook(
    {env, nowMs: start + atMinutes * 60_000, stdin: payload(sid, event, call)},
    {knobs},
  );
  const ms = Math.round(performance.now() - began);
  say(
    `\n=== ${label} (clock +${atMinutes} min, ${event}${call?.command == null ? (call?.tool == null ? '' : ` ${call.tool}`) : `: ${call.command}`})`,
  );
  say(
    `action: ${result.action ?? '-'} · exit ${result.exitCode} · notice: ${result.notice ?? '-'} · measured: ${result.recomputed} · ${ms} ms`,
  );
  if (result.stdout !== '') {
    const json = JSON.parse(result.stdout) as {
      hookSpecificOutput?: {additionalContext?: string};
      systemMessage?: string;
    };
    say('--- additionalContext (Claude):');
    say(json.hookSpecificOutput?.additionalContext ?? '(none)');
    say(
      `--- systemMessage (Justin) is the same text: ${json.systemMessage === json.hookSpecificOutput?.additionalContext}`,
    );
  }
  if (result.stderr !== '') {
    say('--- stderr:');
    say(result.stderr.trimEnd());
  }
  return result;
}

function spentOf(sid: string): number {
  const state = JSON.parse(
    readFileSync(budgetBrakeStatePath(sid, env), 'utf8'),
  ) as {
    verdict: {
      chainRoot?: string;
      kind: string;
      reason?: string;
      spentUsd?: number;
    };
  };
  if (state.verdict.kind !== 'measured' || state.verdict.spentUsd == null) {
    throw new Error(`not measured: ${state.verdict.reason ?? '?'}`);
  }
  say(
    `chain ${state.verdict.chainRoot}: spent $${state.verdict.spentUsd.toFixed(2)}`,
  );
  return state.verdict.spentUsd;
}

say(`scratch state dir: ${scratch}`);
say(`session: ${sessionId}`);

// 0. The chain's real spend, with a budget no chain reaches.
await step('measure (budget out of reach)', sessionId, 'PostToolBatch', 0);
const spent = spentOf(sessionId);

// 1. 80 % of the budget: the 75 % heads-up, once.
defaultUsd = Math.round((spent / 0.8) * 100) / 100;
say(`\n### defaultUsd = $${defaultUsd} (the chain is at 80 %)`);
await step('75 % heads-up', sessionId, 'PostToolBatch', 1);
await step('no second 75 % heads-up', sessionId, 'PostToolBatch', 2.5);

// 2. 200 % of the budget: the 100 % heads-up, once.
defaultUsd = Math.round(spent * 0.5 * 100) / 100;
say(`\n### defaultUsd = $${defaultUsd} (the chain is at 200 %)`);
await step('100 % heads-up', sessionId, 'PostToolBatch', 4);
await step('told 1 minute ago: allowed', sessionId, 'PreToolUse', 5);
await step('told 15 minutes ago: denied', sessionId, 'PreToolUse', 19);
await step('the ask is allowed', sessionId, 'PreToolUse', 19, {
  command:
    "bun run justin-sdk thread budget ask --usd 100 --why 'live test of the budget brake'",
});
await step('PushNotification is allowed', sessionId, 'PreToolUse', 19, {
  tool: 'PushNotification',
});

// 3. The ask, filed for real into the scratch ledger.
const readers = realBudgetChainReaders(env, costCacheDir(env));
const config = {
  defaultUsd,
  defaultUsdSource: 'default' as const,
  estimates: true,
  estimatesSource: 'default' as const,
  mayorDefaultUsd: defaultUsd,
  mayorDefaultUsdSource: 'default' as const,
  mayorWeeklyUsd: null,
  mayorWeeklyUsdSource: 'default' as const,
  mode: 'enforce' as const,
  modeSource: 'default' as const,
  warnPercent: 75,
  warnPercentSource: 'default' as const,
  weeklyUsd: null,
  weeklyUsdSource: 'default' as const,
};
const askContext: BudgetContext = {
  config,
  dollarsPerWeekPercent: QUOTA_DEFAULTS.dollarsPerWeekPercent,
  env: {...env, CLAUDE_CODE_SESSION_ID: sessionId},
  graceMinutes: 30,
  nowMs: start + 19.5 * 60_000,
  readWeek: () => ({kind: 'failed', reason: 'not read in the live test'}),
  readers,
  terminal: false,
};
const asked = runBudgetAsk(askContext, {
  usd: String(Math.round(spent * 0.75)),
  why: 'live test of the budget brake (home-base-5pvrz.4)',
});
say(`\n=== thread budget ask (exit ${asked.exitCode})`);
say(asked.text.trimEnd());
const id = /Filed budget ask (B[0-9]+)/.exec(asked.text)?.[1];
if (id == null) throw new Error('no ask id');

// 4. Approve it, with the /budget guard satisfied by a fixture transcript
// in the real shape (see tests/thread-budget-brake.test.ts).
const fixture = join(scratch, 'budget-guard-fixture.jsonl');
mkdirSync(scratch, {recursive: true});
writeFileSync(
  fixture,
  `${JSON.stringify({
    message: {
      content: `<command-message>budget</command-message>\n<command-name>/budget</command-name>\n<command-args>approve ${id}</command-args>`,
      role: 'user',
    },
    timestamp: new Date(start + 20 * 60_000).toISOString(),
    type: 'user',
  })}\n`,
);
const approved = runBudgetApprove(
  {
    ...askContext,
    env: {...env, CLAUDE_CODE_SESSION_ID: 'justin-budget-fixture'},
    nowMs: start + 20 * 60_000,
    readers: {
      ...readers,
      findTranscript: () => ({path: fixture, status: 'found'}),
    },
  },
  {id, usd: null},
);
say(`\n=== /budget approve ${id} (exit ${approved.exitCode})`);
say(approved.text.trimEnd());

// 5. The next call, inside the cached decision's 60 s: the new grant forces
// a recompute and the pause lifts; the new level re-arms the heads-ups.
await step('after the grant: allowed', sessionId, 'PreToolUse', 19.25);
await step('75 % heads-up at the new level', sessionId, 'PostToolBatch', 21);

if (mayorSession != null) {
  say(`\n### the mayor chain (${mayorSession}), defaultUsd = $1`);
  defaultUsd = 1;
  await step('mayor 100 % heads-up', mayorSession, 'PostToolBatch', 30);
  await step('mayor never paused', mayorSession, 'PreToolUse', 50);
}

say(`\nbrake log: ${join(scratch, 'budget', 'brake.jsonl')}`);
