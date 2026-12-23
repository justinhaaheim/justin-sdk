/**
 * thread/defaults.ts — the thread component's default values, and nothing else.
 *
 * A LEAF on purpose (epic home-base-dchjw D3): `sdk-config.ts` renders these as
 * the printed defaults of `justin-sdk config schema`, and `thread/config.ts`
 * resolves against them. Left in `thread/config.ts`, which imports sdk-config,
 * that would be an import CYCLE — and a cycle whose consts are read at module
 * scope is a temporal-dead-zone crash waiting for a load-order change.
 *
 * They are NOT zod `.default()`s. A default filled in by the parser would
 * destroy the DEFAULT ← user file ← project file layering these knobs resolve
 * through: the project file would then always carry a value, and a knob set once
 * in the user file could never reach a repo whose config parsed at all.
 */

export const THREAD_CONFIG_KEY = 'thread';

/** Off unless something says otherwise (D6). */
export const THREAD_DEFAULT_ENABLED = false;

// NO DEFAULT FOR `startOnSessionStart`. It armed a SessionStart hook that
// created the thread bead before the session had done anything; since
// 2026-10-05 the bead is created on the first captured prompt instead, and the
// key is DEPRECATED and gates nothing (home-base-39co9 D1, D2). It stays in the
// schema (sdk-config.ts) only so configs that carry it keep parsing; a printed
// default would document a switch that no longer exists.

/**
 * Off unless something says otherwise (home-base-p1uj.15).
 *
 * This is the knob with the largest blast radius in the group, and the only one
 * that can take a turn away from Claude: with it on, the `Stop` hook installed
 * by `justin-sdk add thread-hooks` refuses to let a session finish on a report
 * it did not record. Everything else here changes what gets printed or written;
 * this changes whether a session may stop. It stays off until the hook has been
 * watched behave on real sessions, and it is resolved through the same
 * DEFAULT ← user ← project layering as the others so one line in the user file
 * arms it everywhere and one line in a repo's config disarms it there.
 */
export const THREAD_DEFAULT_ENFORCE = false;

/**
 * WHAT the armed Stop hook refuses (home-base-k0b8n.11, epic decision K12).
 *
 * `reportShaped` (the default, and the only behaviour before K12): a final
 * message carrying the report delimiters that was not recorded. `workTurns`
 * ALSO refuses a turn that did real work — a `git commit`, or a turn of at
 * least `enforceMinTurnMinutes` since Justin's last message — and yields
 * without a report archived since that message. It is the refusal EXPERIMENT:
 * stop-check had never blocked a session (measured 2026-09-23), because the
 * sessions that skip the tool end in plain prose. Only meaningful with
 * `enforce` on.
 */
export type ThreadEnforceMode = 'reportShaped' | 'workTurns';

export const THREAD_ENFORCE_MODES: readonly ThreadEnforceMode[] = [
  'reportShaped',
  'workTurns',
];

export const THREAD_DEFAULT_ENFORCE_MODE: ThreadEnforceMode = 'reportShaped';

/** A `workTurns` turn this long (minutes since Justin's last message) is work. */
export const THREAD_DEFAULT_ENFORCE_MIN_TURN_MINUTES = 20;

/**
 * ON unless something says otherwise (home-base-k0b8n.9, K10) — and gated by
 * `enabled`: capture runs only where BOTH are true, so a machine that never
 * turned threads on captures nothing. Capture is also what CREATES a session's
 * thread bead, on its first prompt (home-base-39co9 D1).
 *
 * Default TRUE because Justin asked for it by default (2026-09-23: "by default
 * all user messages and all claude yield messages are captured"). The `thread
 * capture` hook appends every prompt and every final Claude message of a
 * session to a local message log and keeps the thread bead's last messages
 * current without any `thread report`. The knob exists so ONE repo can opt out
 * with one line in its `justin-sdk.config.json`, not to arm something risky:
 * the log never leaves this machine, and the bead write happens in a detached
 * child that never delays a turn.
 */
export const THREAD_DEFAULT_CAPTURE = true;

/**
 * OFF unless something says otherwise (status report v4, epic
 * home-base-vzwbj.4 D6; built by home-base-vzwbj.4.1, 2026-10-11).
 *
 * With it on, the capture hook ALSO files a `session` bead in the repo's own
 * beads workspace on a session's first captured prompt, records it in the
 * sessions index, and injects one context line on every prompt; `thread
 * request` and `thread title` work. With it off nothing of that happens
 * anywhere — the ~/Dev/threads thread bead is written either way. It rides on
 * capture, so it does nothing unless `enabled` and `capture` are on too.
 */
export const THREAD_DEFAULT_SESSION_BEADS = false;

/**
 * Whether `thread nudge` (a PostToolUse hook on Bash, home-base-vzwbj.4.4,
 * epic D3) tells Claude — once per turn — that it committed while no request
 * is in progress for its session. DEFAULT TRUE, but it acts only when
 * `sessionBeads` is on as well, so it costs nothing until v4 is switched on.
 * Never blocks.
 */
export const THREAD_DEFAULT_NUDGE = true;

/**
 * Whether a session names its cmux workspace "[REPO] <session title>"
 * (home-base-j8q3e.5 D6). Off until Justin has read the preview and turns it
 * on (feature-knobs rule).
 */
export const THREAD_DEFAULT_NAME_WORKSPACES = false;

/**
 * Whether a session keeps its title a short summary of the whole conversation
 * (home-base-ys9t7.9.1): `thread status` asks for a refresh when requests were
 * filed after the title was last set, the title-set time is recorded on the
 * session bead, and a successor is asked to extend its predecessor's summary.
 * Off until Justin turns it on (feature-knobs rule).
 */
export const THREAD_DEFAULT_TITLE_SUMMARY = false;

/**
 * home-base-6ujwi D9 (2026-11-18): `thread request` writes the message of
 * Justin's that led to the request into the request bead's description.
 * Off until Justin turns it on (feature-knobs rule); on in home-base.
 */
export const THREAD_DEFAULT_REQUEST_MESSAGE = false;

/**
 * home-base-7761p.23 (2026-11-06): `thread status` saves the block it printed,
 * and the Stop hook sends a session back once when its reply's block differs.
 * Independent of `enforce`. Off by default (feature-knobs rule); on in home-base.
 */
export const THREAD_DEFAULT_TRIM_GUARD = false;

/**
 * home-base-5igc3.124 TL8 (2026-12-21): a report prints, under each question,
 * the link that opens it in the Triage app. ON by default: Justin asked for
 * the links, and without home-base or the app nothing is printed.
 */
export const THREAD_DEFAULT_TRIAGE_LINKS = true;

/**
 * home-base-qzftf.34.2 F1 (2026-12-02): `thread status`'s What to mark names
 * each open question whose timer ran out, with its `thread default-used`
 * command. Off by default (feature-knobs rule): no real question had been
 * marked when it landed, and on main it named defaults that wait for Justin.
 * `thread default-used` and `thread defaults-used` work either way.
 */
export const THREAD_DEFAULT_DEFAULT_USED_PROMPT = false;

/**
 * home-base-qx61b.5 (2026-11-28): `thread done` / `thread archive` on the
 * newest session of a handoff chain close or release the requests and
 * questions it carried from the sessions before it. Off by default
 * (feature-knobs rule): it changes what Justin's own marks close.
 */
export const THREAD_DEFAULT_DONE_CLOSES_CARRIED = false;

/**
 * home-base-fmf1n D7 (2026-11-15): the UserPromptSubmit and Stop hook `thread
 * drafts hook` starts the unsent-drafts scan at most once a wall-clock hour,
 * from a session inside cmux. Off by default (feature-knobs rule); on in
 * home-base.
 */
export const THREAD_DEFAULT_DRAFTS_SCAN_HOOK = false;

/**
 * home-base-kwand.1 (epic D8, 2026-11-17): `thread tabs record` appends the
 * open cmux tabs, read from cmux's own saved session files, to
 * <threads state dir>/tab-records/. ON by default: Justin asked for it. False
 * makes the recorder say it is off and write nothing.
 */
export const THREAD_DEFAULT_TAB_RECORD = true;

/**
 * home-base-1rxt0.4 D3 (2026-11-12): in `thread status`, an open P2 to P4
 * question the last report showed unchanged takes one line. ON by default:
 * Justin asked for it, with a user-level switch to turn it off ("Let's make
 * this change toggleable via a user-level knob/config").
 */
export const THREAD_DEFAULT_COMPACT_QUESTIONS = true;

/**
 * home-base-jm5kg.18 (2026-11-06): the cmux workspace description lists the
 * session chain's requests, and the workspace name is the overarching request's
 * short label. Off by default (feature-knobs rule); on in home-base.
 */
export const THREAD_DEFAULT_WORKSPACE_DESCRIPTION = false;

/**
 * home-base-qx61b.2 R4 (2026-11-28): the `records.md` rule, which tells
 * sessions to file `thread reply` and `thread fyi`, is installed only where
 * this is on. Off by default (feature-knobs rule: it changes what every
 * session is told); on in home-base.
 */
export const THREAD_DEFAULT_RECORDS = false;

/**
 * home-base-1rxt0.14 (2026-11-13): a typed `/full-report` is answered by the
 * UserPromptSubmit hook `thread full-report`, which blocks the prompt with the
 * output of `thread status --full` as the reason shown to Justin, so no model
 * turn happens. Off by default (feature-knobs rule): nobody has yet seen how
 * Claude Code shows a blocked prompt's reason in the terminal or the iPhone app.
 */
export const THREAD_DEFAULT_FULL_REPORT_COMMAND = false;

/**
 * home-base-eoesm D4 (2026-12-04): the status report is shown to Justin and
 * saved by the status-report mod, so Claude writes only its own part. It
 * takes effect only in a session where the mod wrote its marker
 * (`<threads state dir>/mod-reports/<session id>/loaded.json`); without it
 * the old paste path stays. Off by default (feature-knobs rule): not yet seen
 * working in a real session.
 */
export const THREAD_DEFAULT_REPORT_BY_MOD = false;

/**
 * home-base-l2ejg.11 (2026-11-14): every chain of handed-off sessions gets a
 * name from a pool, shown in its titles as `[TAG][Moe-7]`: Simpsons characters
 * until 2026-11-30, then names from Final Fantasy IV, VI and VII
 * (home-base-13h2s.9, chain-name-pool.ts). On by default (feature-knobs rule): Justin asked for it, and
 * it is not controversial. Off: the titles show `[#7]` as before, and no name
 * is handed out or written.
 */
export const THREAD_DEFAULT_CHAIN_NAMES = true;

/**
 * Repo folder names that `thread inbox --by-repo` and the threads TUI's "by
 * repo" grouping list first, in this order (home-base-yukaf.9, D-PINS). Not a
 * feature gate: it only reorders groups. Default none.
 */
export const THREAD_DEFAULT_PINNED_PROJECTS: readonly string[] = [];

/**
 * How far back `thread open` looks when neither --since nor --days is given
 * (home-base-yukaf.22; D-CUTOFF's 7 days). A number and h, d or w: `24h`,
 * `3d`, `2w`. Not a feature gate: it only sets the default window.
 */
export const THREAD_DEFAULT_OPEN_SINCE = '7d';

/**
 * How far a request can get, in order (status report v4, epic
 * home-base-vzwbj.4 D1 "STAGES"; built by home-base-vzwbj.4.3). `thread stage
 * <request> <name>` labels the request `stage:<name>`, and Part 1 shows the
 * highest one reached and the next. A name outside this ladder is refused.
 * Not a feature gate: it only names the rungs.
 */
export const THREAD_DEFAULT_STAGES: readonly string[] = [
  'code-done',
  'tested',
  'built',
  'link-sent',
  'approved',
];

/**
 * ON unless something says otherwise (home-base-p1uj.11) — the one knob here
 * whose default is true.
 *
 * It can be, because it is not a feature gate: threads now live in their own
 * repo whose only writer is this tool, so committing after a write is simply
 * finishing the write. The knob exists to turn the commit OFF for someone who
 * wants to batch them (or whose threads repo is not a git repo at all), not to
 * arm something risky. D13 — "the tool does not commit" — was retracted with
 * the move, because the hazard it named was racing ~/Dev/life's index, and
 * there is no longer another writer to race.
 */
export const THREAD_DEFAULT_AUTO_COMMIT = true;

/**
 * ON unless something says otherwise (home-base-p1uj.20, D22) — the second knob
 * here whose default is true, and for the same reason as `autoCommit`.
 *
 * The threads repo got a private remote on 2026-09-15, and pushing is how the
 * commit stops being a backup that only exists on one laptop. It is not a
 * feature gate: nothing new becomes possible when it is on, and the failure it
 * can produce is a warning about a push, never a lost report. It is a knob at
 * all so a machine that should stay local — a clone with no remote, a laptop on
 * a metered connection, a debugging run that should not touch the network — can
 * say so in one line, and so the whole behaviour can be turned off without
 * turning off the commit it follows.
 */
export const THREAD_DEFAULT_AUTO_PUSH = true;

/**
 * ON unless something says otherwise (home-base-p1uj.14, D19).
 *
 * Also not a feature gate: it picks between two spellings of the same header.
 * True is the shorter one Justin asked for on 2026-09-14 — emoji-prefixed values
 * with no field titles — and false restores the titled fields for anywhere the
 * emoji do not render (a log file, a pipe into something that strips them).
 */
export const THREAD_DEFAULT_EMOJI_HEADER = true;

/**
 * Which UI `thread answer` puts in front of Justin (home-base-p1uj.12).
 *
 * `ink` is a REAL member of this union even though no Ink UI ships, and that is
 * deliberate. The bead named three values; the spike measured Ink and rejected
 * it (no maintained multi-line editor exists for it — the verdict with its
 * numbers is in the bead's notes). Accepting `ink` and silently running
 * something else would be the reassuring kind of wrong, and dropping it from the
 * union would turn a considered rejection into a typo. So it parses, and
 * `thread answer` refuses it in one line that names the verdict.
 */
export type ThreadAnswerUi = 'classic' | 'ink' | 'web';

/** The spike winner (home-base-p1uj.12). */
export const THREAD_DEFAULT_ANSWER_UI: ThreadAnswerUi = 'web';

export const THREAD_ANSWER_UIS: readonly ThreadAnswerUi[] = [
  'classic',
  'ink',
  'web',
];

/**
 * Which dashboard `thread dashboard` opens (home-base-yukaf.11, D-WEB).
 *
 * `tui` is the full-screen terminal dashboard (`bun run threads` in
 * home-base). `web` is the EXPERIMENT: a page on 127.0.0.1 whose buttons run
 * the same commands the TUI's keys run. Default `tui` until Justin has tried
 * the page (feature-knobs rule); `--web` / `--tui` override it per run.
 */
export type ThreadDashboardUi = 'tui' | 'web';

export const THREAD_DEFAULT_DASHBOARD_UI: ThreadDashboardUi = 'tui';

export const THREAD_DASHBOARD_UIS: readonly ThreadDashboardUi[] = [
  'tui',
  'web',
];

/**
 * Which tracker holds a repo's beads (home-base-5igc3.97 D3): br (beads_rust,
 * SQLite) or bd (bd 1.1.0, embedded Dolt). bd is used only where a repo says
 * "bd" and its `.beads/` is a bd workspace; removing the key is the off switch.
 */
export type ThreadTracker = 'bd' | 'br';

export const THREAD_DEFAULT_TRACKER: ThreadTracker = 'br';

export const THREAD_TRACKERS: readonly ThreadTracker[] = ['br', 'bd'];

/**
 * How the per-prompt `[thread]` line is spelled (home-base-jj6lf.6, epic
 * home-base-jj6lf D2, D4). `full` is the line as it was before the knob, byte
 * for byte. `short` drops the session bead id, the title and the rules path,
 * and keeps the request counts, both commands and every extra part (Justin's
 * new answers, the handoff pickup warning, an unreadable-count note). Default
 * `full` until Justin turns it on (D2: turning it on changes what every
 * session is sent).
 */
export type ThreadSessionLineForm = 'full' | 'short';

export const THREAD_DEFAULT_SESSION_LINE: ThreadSessionLineForm = 'full';

export const THREAD_SESSION_LINE_FORMS = [
  'full',
  'short',
] as const satisfies readonly ThreadSessionLineForm[];

// ---------------------------------------------------------------------------
// componentConfig.thread.handoff (epic home-base-mbnjv C1)
// ---------------------------------------------------------------------------

/**
 * What happens to the handed-off session's tab once its successor has linked
 * (epic home-base-mbnjv D6): `keep` leaves it running, `exit` ends Claude Code
 * there and leaves a tombstone, `close` closes the tab.
 */
export const HANDOFF_PREDECESSOR_MODES = ['keep', 'exit', 'close'] as const;

export type HandoffPredecessorMode = (typeof HANDOFF_PREDECESSOR_MODES)[number];

/**
 * The `--permission-mode` choices of the installed claude (2.1.312, measured
 * 2026-10-29 by the epic's conductor). The successor gets one explicitly (D7).
 */
export const HANDOFF_PERMISSION_MODES = [
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'manual',
  'dontAsk',
  'plan',
] as const;

export type HandoffPermissionMode = (typeof HANDOFF_PERMISSION_MODES)[number];

/**
 * What a handoff does when its usage reading is unknown: no history, a failed
 * newest sample, or one older than maxSampleAgeMinutes (home-base-2gi9h.7,
 * Justin 2026-11-12). `allow` hands off anyway and says so in its output and
 * on the session bead; `refuse` is the behaviour before that date. A known-high
 * reading refuses either way, and so does a stale one whose week window was
 * over its ceiling and has not reset since. `thread spawn` follows the same
 * setting (home-base-kj353, Justin 2026-11-19): with `allow` it starts the
 * session and says so in its output and on the calling session's bead.
 */
export const HANDOFF_USAGE_UNKNOWN_MODES = ['allow', 'refuse'] as const;

export type HandoffUsageUnknownMode =
  (typeof HANDOFF_USAGE_UNKNOWN_MODES)[number];

/**
 * The handoff knob's defaults (C1). `successor: false` is the feature knob
 * (D10): off, `thread handoff` behaves exactly as it did before the epic.
 *
 * `maxLiveSessions` was set from a measurement on Justin's machine
 * (home-base-mbnjv.1 notes, 2026-10-29): the number and the reasoning live
 * there, not here, because they go stale.
 */
export const HANDOFF_DEFAULTS = {
  autoPickup: false,
  // home-base-13h2s.7 D1: a session may continue by compaction (`thread
  // handoff` by compaction, the PreCompact guidance, the after-compaction
  // context); every session whose bead can be read since home-base-5igc3.68.1,
  // mayor sessions only before. Off: everything is as before.
  compact: false,
  maxLiveSessions: 25,
  maxUnattendedHandoffs: 3,
  permissionMode: 'auto' as HandoffPermissionMode,
  pickupMessages: false,
  predecessor: 'keep' as HandoffPredecessorMode,
  // home-base-n1qy7.16 E1: on for every session in every project; false is
  // the off switch (E4).
  readMessages: true,
  successor: false,
  usage: {
    maxSampleAgeMinutes: 150,
    maxSessionPercent: 85,
    maxWeekPercent: 90,
    onUnknown: 'allow' as HandoffUsageUnknownMode,
    paceHold: false,
  },
} as const;

/**
 * The pacing rule's margins, in points ahead of an even pace (thread/pacing.ts,
 * home-base-jm5kg.17). PLACEHOLDERS (2026-11-06): home-base-npbse.5's default,
 * to be replaced by margins proposed from two weeks of data. `paceHold` above
 * stays false until then.
 */
export const PACING_DEFAULTS = {
  holdPointsAhead: 25,
  warnPointsAhead: 10,
} as const;

// ---------------------------------------------------------------------------
// componentConfig.thread.spawn (home-base-11ya7.9)
// ---------------------------------------------------------------------------

/**
 * Who may run `thread spawn`. `allowed: false` is the default: the command
 * refuses, dry run included, in every repo that does not turn it on. Justin
 * (2026-11-03): "in general I don't want cc sessions spawning their own new
 * sessions … this is a command that I expect only home-base will be running."
 */
export const SPAWN_DEFAULTS = {
  allowed: false,
  /** home-base-5uu56.2.4: off until a real spawn has shown it working. */
  holdersGate: false,
} as const;

// ---------------------------------------------------------------------------
// componentConfig.thread.budget (home-base-5pvrz.2, epic home-base-5pvrz D6)
// ---------------------------------------------------------------------------

/**
 * What the chain budget does (home-base-5pvrz.3, epic B10): `off` refuses
 * `thread budget ask` (exit 3) and nothing else; `notify` is the heads-ups and
 * the asks; `enforce` adds the brake (dispatch 4, home-base-5pvrz.4).
 */
export const BUDGET_MODES = ['off', 'notify', 'enforce'] as const;

export type BudgetMode = (typeof BUDGET_MODES)[number];

/**
 * The estimates ledger (home-base-5pvrz.2) and the chain budget
 * (home-base-5pvrz.3, epic B3 and B10).
 *
 * - `estimates: true`: Justin asked for it, and it only records (feature-knobs
 *   rule: land it on). False: `thread estimate` exits 3 and writes nothing;
 *   `thread estimates` reads either way.
 * - `mode: 'notify'`: heads-ups and asks, nothing refused (home-base-5igc3.41,
 *   2026-12-05). Justin, after the brake paused three of his sessions that
 *   day: "Let's DISABLE any blocking of sessions right now due to the budget
 *   … It's important to me that this tooling help, but more important that it
 *   not get in the way of work I want to proceed." 'enforce' (the heads-ups
 *   and the brake, dispatch 4, home-base-5pvrz.4) stays available, opt-in only.
 * - `defaultUsd` and `mayorDefaultUsd`: $200 a chain, the mayor's the same
 *   (Justin, Q500: "a budget for the mayor sessions just like all the other
 *   ones"). Measured 2026-12-03 over 30 days: $200 covers 209 of 218
 *   non-mayor chains.
 * - `warnPercent: 75`: the first heads-up (B4, dispatch 4).
 * - `weeklyUsd` and `mayorWeeklyUsd`: a chain's budget for its spend inside
 *   the current usage week, beside its lifetime one (home-base-5igc3.41;
 *   Justin, 2026-12-05: "I'd like to be able to set both. I suspect the weekly
 *   budget will actually be more useful in practice."). Null: no weekly
 *   budget, so nothing changes until he sets one.
 */
export const BUDGET_DEFAULTS = {
  defaultUsd: 200,
  estimates: true,
  mayorDefaultUsd: 200,
  mayorWeeklyUsd: null as null | number,
  mode: 'notify' as BudgetMode,
  warnPercent: 75,
  weeklyUsd: null as null | number,
} as const;

// ---------------------------------------------------------------------------
// componentConfig.thread.runApproved (home-base-vy95a.17.1)
// ---------------------------------------------------------------------------

/**
 * Off until Justin turns it on: `thread run-approved` refuses (exit 3) and
 * runs nothing. It decides when a command counts as approved by him, so it
 * lands off (feature-knobs rule: experimental, not yet seen working live).
 */
export const RUN_APPROVED_DEFAULTS = {
  enabled: false,
} as const;

// ---------------------------------------------------------------------------
// componentConfig.thread.permissionCheck (home-base-8etk4.1)
// ---------------------------------------------------------------------------

/**
 * Off until Justin turns it on: `thread ask` files every valid question, as
 * before. On, it refuses a P0 that only asks permission to merge, push,
 * publish or leave a worktree, and prints how to file it anyway.
 */
export const PERMISSION_CHECK_DEFAULTS = {
  enabled: false,
} as const;

// ---------------------------------------------------------------------------
// componentConfig.thread.changeCheck (home-base-5igc3.127.3)
// ---------------------------------------------------------------------------

/**
 * On: Justin asked that every question which asks him to approve a change shows
 * him the change (home-base-5igc3.127). `thread ask` sends such a question back
 * when it names none, and prints how to add it and how to file it without one.
 */
export const CHANGE_CHECK_DEFAULTS = {
  enabled: true,
} as const;

// ---------------------------------------------------------------------------
// componentConfig.thread.tryCheck (home-base-5igc3.139.1)
// ---------------------------------------------------------------------------

/**
 * Off until Justin turns it on: `thread ask` files a question that asks him to
 * try finished work, as before. On, it refuses such a P0 and prints what to do
 * instead and how to file it anyway.
 */
export const TRY_CHECK_DEFAULTS = {
  enabled: false,
} as const;

// ---------------------------------------------------------------------------
// componentConfig.thread.popupCheck (home-base-8etk4.4)
// ---------------------------------------------------------------------------

/** What `thread popup-check` may do with a pop-up question; popup-check-knob.ts says what each means. */
export const POPUP_CHECK_MODES = ['off', 'permission', 'inbox'] as const;

/** Off until Justin turns it on: every pop-up opens, as before. */
export const POPUP_CHECK_DEFAULTS = {
  mode: 'off',
} as const;

// ---------------------------------------------------------------------------
// componentConfig.thread.continueOnAnswers (home-base-qzftf.42.1)
// ---------------------------------------------------------------------------

/**
 * Off until Justin has watched one live test (home-base-taxig.2 criterion
 * 10): `thread continue-request` writes no request and the
 * continue-on-answers mod submits nothing. His 2026-12-07 words ask for it on
 * by default; that flip is a later step of home-base-qzftf.42.
 */
export const THREAD_DEFAULT_CONTINUE_ON_ANSWERS = false;

// ---------------------------------------------------------------------------
// componentConfig.thread.quota (request home-base-ys9t7.5, D5)
// ---------------------------------------------------------------------------

/**
 * What the spend quota does (D5): `off` computes nothing, `observe` computes
 * every verdict and logs what it would have refused, `enforce` refuses and
 * denies. The verdict itself never reads the mode; its callers do.
 */
export const QUOTA_MODES = ['off', 'observe', 'enforce'] as const;

export type QuotaMode = (typeof QUOTA_MODES)[number];

/** The model families a quota rate is set for (D1). */
export const QUOTA_RATE_FAMILIES = [
  'fable',
  'opus',
  'sonnet',
  'other',
] as const;

export type QuotaRateFamily = (typeof QUOTA_RATE_FAMILIES)[number];

/**
 * The quota's defaults (D5). `mode: 'off'` is the feature knob
 * (feature-knobs rule). The dollar rates were fitted against the session-cost
 * estimator by `claude-usage calibrate` on 2026-10-30 (home-base-ys9t7.5.1):
 * list-price dollars per 1 % of Justin's week, per model family. `other`
 * (haiku and any other priced family) takes the most expensive per percent,
 * fable's, so an unfitted family is never undercounted.
 */
export const QUOTA_DEFAULTS = {
  attendedGraceMinutes: 30,
  chainWeekPercent: 5,
  dollarsPerWeekPercent: {
    fable: 12.9,
    opus: 32.3,
    other: 12.9,
    sonnet: 16.8,
  },
  floorWeekPercent: 75,
  mode: 'off' as QuotaMode,
  projectDayWeekPercent: 10,
  recheckSeconds: 60,
} as const;
