/**
 * `thread budget`'s help text and its status options (home-base-5pvrz.3).
 * Kept apart from budget-command.ts so command.ts can import it statically
 * without loading the pricing code: `--help` prints and does nothing else.
 */

import type {Argv} from 'yargs';

export const BUDGET_STATUS_NARRATIVE = `WHAT A CHAIN IS (epic home-base-5pvrz B1): a session and the sessions that continue it by handoff. A spawned session is its own chain. Subagents count with the session that ran them.

WHAT IT HAS SPENT (B2): every request of every member, main transcript and subagents, at list price (session-cost.ts), over the chain's whole life, whether or not Justin was typing. A figure that misses something (a transcript not found, a model with no list price, a file that could not be read) reads "at least", with the reason.

ITS BUDGET (B3): componentConfig.thread.budget.defaultUsd (200), or mayorDefaultUsd (200) for a chain with a member labelled session-role:mayor, plus every grant for the chain's root in <threads state dir>/budget/grants.jsonl.

WEEK SHARE (home-base-5pvrz.6): beside its dollars, each chain's % of week, estimated at list price. Each model's dollars are converted with the spend quota's dollars per 1 % of the week per model family, componentConfig.thread.quota.dollarsPerWeekPercent (fable 12.9, opus 32.3, sonnet 16.8, other 12.9; haiku and any other family take "other"). Fitted on 2026-10-30, so an estimate. "≥" when the dollars are "at least"; "?" when the share cannot be converted, with the reason in the full view and in --json (weekShare), never 0.

ATTENDED: a line Justin typed in any member within componentConfig.thread.quota.attendedGraceMinutes (30).

THE CACHE (B9): each transcript file's dollars, and its dollars by model, are kept in <threads state dir>/budget/cost-cache/<session id>.v2.json, so a second run prices only the bytes added since. The last line says how much was read.

--brief prints at most 6 lines, for the mayor. --json prints every row with its members.

Knob: componentConfig.thread.budget (mode, defaultUsd, mayorDefaultUsd, warnPercent; \`justin-sdk config schema\`). Status reads whatever the mode.

Built for home-base-5pvrz.3 (2026-12-05).`;

export const BUDGET_ASK_NARRATIVE = `WHEN TO ASK: when you expect this chain to need more than its budget to finish its work. Ask early, with an estimate; the ask never stops the session.

A GOOD --why names three things:

  1. What the work will build.

  2. Why it is worth the money.

  3. How you made the estimate (past chains of similar work: \`bun run claude-usage work --days 30\` in home-base).

THE PUSH: the command prints one paragraph that stands alone, because Justin may not remember this session. Send it with your PushNotification tool, then keep working. He answers with /budget approve B<n> or /budget deny B<n>.

The ask line holds: id, at, chainRoot, sessionId (CLAUDE_CODE_SESSION_ID), sessionBeadId, usd, why, spentUsd, spentAtLeast and budgetUsd. Ids are taken under a lock, so two sessions never get the same one. A subagent shares its parent's session id, so an ask it files is its parent chain's.

Knob: componentConfig.thread.budget.mode, default "enforce". "off": this exits 3 and writes nothing.

Built for home-base-5pvrz.3 (2026-12-05).`;

export const BUDGET_DECIDE_NARRATIVE = `ONLY JUSTIN'S /budget COMMAND RUNS THIS (epic home-base-5pvrz B6). It refuses (exit 3, one line, nothing written) unless the latest line Justin typed in the running session (CLAUDE_CODE_SESSION_ID, read from its own transcript) is a /budget command. A session cannot grant itself budget.

Approve writes the decision to <threads state dir>/budget/asks.jsonl and a grant to grants.jsonl. Deny writes only the decision. Grant writes only a grant. An ask is decided once: a second approve or deny exits 2.

Built for home-base-5pvrz.3 (2026-12-05).`;

/** The options of `budget` and `budget status`. */
export function budgetStatusOptions<T>(yy: Argv<T>) {
  return yy
    .option('days', {
      default: 1,
      describe: 'Chains with a request in the last N days',
      global: false,
      type: 'number' as const,
    })
    .option('json', {
      default: false,
      describe: 'Print every row and its members as JSON',
      global: false,
      type: 'boolean' as const,
    })
    .option('brief', {
      default: false,
      describe: 'At most 6 lines, for the mayor',
      global: false,
      type: 'boolean' as const,
    });
}

export async function runBudgetStatusFromArgv(argv: {
  brief?: boolean;
  days?: number;
  json?: boolean;
}): Promise<number> {
  const {runThreadBudgetStatus} = await import('./budget-command');
  return await runThreadBudgetStatus({
    brief: argv.brief === true,
    days: argv.days ?? null,
    json: argv.json === true,
  });
}
