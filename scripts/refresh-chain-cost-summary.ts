#!/usr/bin/env bun
/**
 * home-base-z2ynt.5 E6: refresh one session's chain cost summary by hand and
 * print what was written and what the reader reads back. Run from
 * pkg/justin-sdk: `bun run refresh:chain-cost-summary [session id]` (default:
 * CLAUDE_CODE_SESSION_ID). It writes the real summary file, as the
 * statusline's refresher would.
 */

import {
  chainCostSummaryPath,
  readChainCostSummary,
  refreshChainCostSummary,
} from '../src/thread/chain-cost-summary';

const HELP = `bun run refresh:chain-cost-summary [session id]   (from pkg/justin-sdk)

Refreshes one session's chain cost summary file (home-base-z2ynt.5 E6) and
prints the result and what readChainCostSummary reads back. Default session:
CLAUDE_CODE_SESSION_ID. --help prints this and does nothing else.`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const sessionId = args[0] ?? process.env.CLAUDE_CODE_SESSION_ID ?? '';
  if (sessionId === '') {
    console.error('no session id: pass one, or set CLAUDE_CODE_SESSION_ID');
    return 2;
  }
  const started = performance.now();
  const result = await refreshChainCostSummary({
    env: process.env,
    nowMs: Date.now(),
    sessionId,
  });
  const ms = Math.round(performance.now() - started);
  console.log(`refresh: ${result.kind} in ${ms} ms`);
  const path = chainCostSummaryPath(process.env, sessionId);
  if (path == null) return 2;
  console.log(JSON.stringify(readChainCostSummary(path), null, 2));
  return result.kind === 'failed' ? 1 : 0;
}

process.exit(await main());
