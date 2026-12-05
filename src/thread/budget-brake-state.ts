/**
 * Where the budget brake keeps its cached decision per session, and the one
 * question `thread stop-check` asks of it (home-base-5pvrz.5): is this session
 * paused by its usage budget right now?
 *
 * Its own file so the Stop hook can ask without loading the brake's shell
 * parser or the budget core: it imports only node:fs, node:path and paths.ts,
 * as quota-brake-state.ts does for the spend quota's brake.
 */

import {readFileSync} from 'node:fs';
import {join} from 'node:path';

import {type EnvLike, threadsStateDir} from './paths';

/** `<threads state dir>/budget/brake/<session id>.json` (budget-brake.ts writes it). */
export function budgetBrakeStatePath(sessionId: string, env: EnvLike): string {
  return join(threadsStateDir(env), 'budget', 'brake', `${sessionId}.json`);
}

/**
 * Is this session paused by its usage budget, as its cached state says: mode
 * enforce and `paused` true (the brake's latest decision for it was a deny,
 * or an allow-listed call made while paused)? A paused session must be let
 * stop: its tool calls are denied, so a Stop block would loop it on denials.
 * Any failure to read is `false`: the Stop hook then decides as it always did.
 */
export function sessionBudgetPaused(sessionId: string, env: EnvLike): boolean {
  try {
    const parsed = JSON.parse(
      readFileSync(budgetBrakeStatePath(sessionId, env), 'utf8'),
    ) as {mode?: unknown; paused?: unknown} | null;
    return parsed?.mode === 'enforce' && parsed.paused === true;
  } catch {
    return false;
  }
}
