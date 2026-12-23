/**
 * The `thread` knob (home-base-p1uj D6) — the first application of the
 * feature-knobs rule.
 *
 * `componentConfig.thread.enabled`, DEFAULT OFF, settable in the user file
 * (`~/.config/justin-sdk/config.json`, applies to every repo on this machine)
 * and overridable per repo in the committed `justin-sdk.config.json`. The point
 * of the knob is that a half-built feature can be dogfooded in one session
 * without changing anything for the other twenty: with it off, `thread prepare`
 * prints `THREADS: DISABLED` and the rule falls back to the plain text status
 * report.
 *
 * A file that fails schema validation contributes NOTHING rather than being
 * half-applied — the same rule the healthNotices layer follows — but unlike
 * that layer the problem is not swallowed here: the resolution carries a
 * `problems` list, and `prepare` prints it. A knob that reads as "off" because
 * of a typo three levels down is exactly the silent-shaped failure rule 6 is
 * about.
 */

import type {EnvLike} from './paths';

import {existsSync, readFileSync, statSync} from 'fs';
import {basename, dirname, join, resolve} from 'path';

import {primaryOfClaudeWorktreePath} from '../claude-worktree-path';
import {findProjectRoot} from '../health-notices';
import {
  describeConfigOutcome,
  isConfigProblem,
  readProjectConfig,
  readUserConfig,
} from '../sdk-config';
import {readUsageCheckLayers, resolveUsageCheckConfig} from '../usage-check';
import {resolveBudgetConfig, type ResolvedBudgetConfig} from './budget-knob';
import {
  resolveChangeCheckConfig,
  type ResolvedChangeCheckConfig,
} from './change-check-knob';
import {
  resolveContinueOnAnswersConfig,
  type ResolvedContinueOnAnswersConfig,
} from './continue-on-answers-knob';
import {
  THREAD_ANSWER_UIS,
  THREAD_CONFIG_KEY,
  THREAD_DASHBOARD_UIS,
  THREAD_DEFAULT_ANSWER_UI,
  THREAD_DEFAULT_AUTO_COMMIT,
  THREAD_DEFAULT_AUTO_PUSH,
  THREAD_DEFAULT_CAPTURE,
  THREAD_DEFAULT_CHAIN_NAMES,
  THREAD_DEFAULT_COMPACT_QUESTIONS,
  THREAD_DEFAULT_DASHBOARD_UI,
  THREAD_DEFAULT_DEFAULT_USED_PROMPT,
  THREAD_DEFAULT_DONE_CLOSES_CARRIED,
  THREAD_DEFAULT_DRAFTS_SCAN_HOOK,
  THREAD_DEFAULT_EMOJI_HEADER,
  THREAD_DEFAULT_ENABLED,
  THREAD_DEFAULT_ENFORCE,
  THREAD_DEFAULT_ENFORCE_MIN_TURN_MINUTES,
  THREAD_DEFAULT_ENFORCE_MODE,
  THREAD_DEFAULT_FULL_REPORT_COMMAND,
  THREAD_DEFAULT_NAME_WORKSPACES,
  THREAD_DEFAULT_NUDGE,
  THREAD_DEFAULT_OPEN_SINCE,
  THREAD_DEFAULT_PINNED_PROJECTS,
  THREAD_DEFAULT_RECORDS,
  THREAD_DEFAULT_REPORT_BY_MOD,
  THREAD_DEFAULT_REQUEST_MESSAGE,
  THREAD_DEFAULT_SESSION_BEADS,
  THREAD_DEFAULT_SESSION_LINE,
  THREAD_DEFAULT_STAGES,
  THREAD_DEFAULT_TAB_RECORD,
  THREAD_DEFAULT_TITLE_SUMMARY,
  THREAD_DEFAULT_TRACKER,
  THREAD_DEFAULT_TRIAGE_LINKS,
  THREAD_DEFAULT_TRIM_GUARD,
  THREAD_DEFAULT_WORKSPACE_DESCRIPTION,
  THREAD_ENFORCE_MODES,
  THREAD_SESSION_LINE_FORMS,
  THREAD_TRACKERS,
  type ThreadAnswerUi,
  type ThreadDashboardUi,
  type ThreadEnforceMode,
  type ThreadSessionLineForm,
  type ThreadTracker,
} from './defaults';
import {type ResolvedHandoffConfig, resolveHandoffConfig} from './handoff-knob';
import {parseSince} from './open-filters';
import {
  type ResolvedPermissionCheckConfig,
  resolvePermissionCheckConfig,
} from './permission-check-knob';
import {
  type ResolvedPopupCheckConfig,
  resolvePopupCheckConfig,
} from './popup-check-knob';
import {type ResolvedQuotaConfig, resolveQuotaConfig} from './quota-knob';
import {
  type ResolvedRunApprovedConfig,
  resolveRunApprovedConfig,
} from './run-approved-knob';
import {type ResolvedSpawnConfig, resolveSpawnConfig} from './spawn-knob';
import {
  type ResolvedTryCheckConfig,
  resolveTryCheckConfig,
} from './try-check-knob';

export function isThreadTracker(value: unknown): value is ThreadTracker {
  return (
    typeof value === 'string' &&
    (THREAD_TRACKERS as readonly string[]).includes(value)
  );
}

export function isThreadDashboardUi(
  value: unknown,
): value is ThreadDashboardUi {
  return (
    typeof value === 'string' &&
    (THREAD_DASHBOARD_UIS as readonly string[]).includes(value)
  );
}

function isThreadEnforceMode(value: unknown): value is ThreadEnforceMode {
  return (
    typeof value === 'string' &&
    (THREAD_ENFORCE_MODES as readonly string[]).includes(value)
  );
}

function isThreadSessionLineForm(
  value: unknown,
): value is ThreadSessionLineForm {
  return (
    typeof value === 'string' &&
    (THREAD_SESSION_LINE_FORMS as readonly string[]).includes(value)
  );
}

export function isThreadAnswerUi(value: unknown): value is ThreadAnswerUi {
  return (
    typeof value === 'string' &&
    (THREAD_ANSWER_UIS as readonly string[]).includes(value)
  );
}

/** A declared `projectTag`: 1–12 of A-Z, 0-9 and "-" (home-base-bomy5.7.1). */
export const PROJECT_TAG_FORMAT = /^[A-Z0-9-]{1,12}$/;

/** Which layer decided one knob's value. */
export type ThreadConfigSource = 'default' | 'project' | 'user';

export interface ResolvedThreadConfig {
  /** Which UI `thread answer` opens. */
  answerUi: ThreadAnswerUi;
  /** Which layer decided `answerUi`. */
  answerUiSource: ThreadConfigSource;
  /** Whether the tool commits `.beads/issues.jsonl` after each write batch. */
  autoCommit: boolean;
  /** Which layer decided `autoCommit`. */
  autoCommitSource: ThreadConfigSource;
  /** Whether a successful commit is followed by `git push origin HEAD` (D22). */
  autoPush: boolean;
  /** Which layer decided `autoPush`. */
  autoPushSource: ThreadConfigSource;
  /**
   * home-base-5pvrz.2 (epic D6): the estimates ledger's switch. On by default;
   * off, `thread estimate` exits 3 and writes nothing.
   */
  budget: ResolvedBudgetConfig;
  /**
   * Whether the `thread capture` hooks record every prompt and yield (K10).
   * The RAW knob — capture runs only when this AND `enabled` are true; use
   * `captureActive` for that answer.
   */
  capture: boolean;
  /** `enabled && capture`: what the hook actually branches on (K10). */
  captureActive: boolean;
  /** Which layer decided `capture`. */
  captureSource: ThreadConfigSource;
  /**
   * home-base-l2ejg.11: each chain of handed-off sessions is named from a pool
   * (`[TAG][Moe-7]`). On by default; off shows `[#7]` and names nothing.
   */
  chainNames: boolean;
  /** Which layer decided `chainNames`. */
  chainNamesSource: ThreadConfigSource;
  /**
   * `componentConfig.thread.changeCheck` (home-base-5igc3.127.3): whether
   * `thread ask` sends back a question that asks Justin to approve a change
   * and names none. Default on; see change-check-knob.ts.
   */
  changeCheck: ResolvedChangeCheckConfig;
  /**
   * home-base-1rxt0.4 D3: unchanged P2 to P4 questions take one line in
   * `thread status`. On by default; the user file turns it off everywhere.
   */
  compactQuestions: boolean;
  /** Which layer decided `compactQuestions`. */
  compactQuestionsSource: ThreadConfigSource;
  /**
   * `componentConfig.thread.continueOnAnswers` (home-base-qzftf.42.1):
   * whether `thread continue-request` may write a request. Default off, and
   * only the user file can turn it on; see continue-on-answers-knob.ts.
   */
  continueOnAnswers: ResolvedContinueOnAnswersConfig;
  /**
   * Which dashboard `thread dashboard` opens without --web / --tui
   * (home-base-yukaf.11, D-WEB). Default `tui`; a misspelled value is NAMED
   * in `problems` and ignored.
   */
  dashboardUi: ThreadDashboardUi;
  /** Which layer decided `dashboardUi`. */
  dashboardUiSource: ThreadConfigSource;
  /**
   * home-base-qzftf.34.2 F1: What to mark names each open question whose timer
   * ran out, with its `thread default-used` command. Off by default.
   */
  defaultUsedPrompt: boolean;
  /** Which layer decided `defaultUsedPrompt`. */
  defaultUsedPromptSource: ThreadConfigSource;
  /**
   * home-base-qx61b.5: `thread done` / `thread archive` on the newest session
   * of a handoff chain close or release what it carried from the sessions
   * before it. Off by default.
   */
  doneClosesCarried: boolean;
  /** Which layer decided `doneClosesCarried`. */
  doneClosesCarriedSource: ThreadConfigSource;
  /**
   * home-base-fmf1n D7: the hook `thread drafts hook` starts the unsent-drafts
   * scan at most once a wall-clock hour. Off by default.
   */
  draftsScanHook: boolean;
  /** Which layer decided `draftsScanHook`. */
  draftsScanHookSource: ThreadConfigSource;
  /** Whether the report header is emoji-prefixed values or titled fields (D19). */
  emojiHeader: boolean;
  /** Which layer decided `emojiHeader`. */
  emojiHeaderSource: ThreadConfigSource;
  enabled: boolean;
  /** Whether the Stop hook may block a report it cannot prove was recorded. */
  enforce: boolean;
  /** `workTurns` turns of at least this many minutes count as work (K12). */
  enforceMinTurnMinutes: number;
  enforceMinTurnMinutesSource: ThreadConfigSource;
  /** What the armed Stop hook refuses (K12). Default `reportShaped`. */
  enforceMode: ThreadEnforceMode;
  enforceModeSource: ThreadConfigSource;
  /** Which layer decided `enforce`. */
  enforceSource: ThreadConfigSource;
  /**
   * home-base-1rxt0.14: a typed `/full-report` is blocked by the
   * UserPromptSubmit hook `thread full-report`, with the full status report as
   * the reason shown to Justin. Off by default.
   */
  fullReportCommand: boolean;
  /** Which layer decided `fullReportCommand`. */
  fullReportCommandSource: ThreadConfigSource;
  /**
   * `componentConfig.thread.handoff` (epic home-base-mbnjv C1): whether
   * `thread handoff` starts a successor, and the limits its gate enforces.
   * Each field is resolved per layer on its own; see handoff-knob.ts.
   */
  handoff: ResolvedHandoffConfig;
  /**
   * Whether a session names its cmux workspace after its title
   * (home-base-j8q3e.5 D6). Off by default.
   */
  nameWorkspaces: boolean;
  /** Which layer decided `nameWorkspaces`. */
  nameWorkspacesSource: ThreadConfigSource;
  /**
   * Whether the PostToolUse `thread nudge` may speak (home-base-vzwbj.4.4).
   * It also needs `sessionBeads`.
   */
  nudge: boolean;
  /** Which layer decided `nudge`. */
  nudgeSource: ThreadConfigSource;
  /**
   * The window `thread open` uses when neither --since nor --days is given
   * (home-base-yukaf.22): `24h`, `3d`, `2w`. A value parseSince refuses is
   * NAMED in `problems` and ignored.
   */
  openSince: string;
  /** Which layer decided `openSince`. */
  openSinceSource: ThreadConfigSource;
  /**
   * `componentConfig.thread.permissionCheck` (home-base-8etk4.1): whether
   * `thread ask` refuses a P0 that only asks permission to merge, push,
   * publish or leave a worktree. Default off; see permission-check-knob.ts.
   */
  permissionCheck: ResolvedPermissionCheckConfig;
  /**
   * D-PINS (home-base-yukaf.9): repo folder names listed first in every
   * by-repo view, in order. A value that is not a list of non-empty strings
   * is NAMED in `problems` and ignored.
   */
  pinnedProjects: readonly string[];
  /** Which layer decided `pinnedProjects`. */
  pinnedProjectsSource: ThreadConfigSource;
  /**
   * `componentConfig.thread.popupCheck` (home-base-8etk4.4): what `thread
   * popup-check` does with a question asked as a pop-up in the session's tab.
   * Default off; see popup-check-knob.ts.
   */
  popupCheck: ResolvedPopupCheckConfig;
  /** Human-readable config read problems. Empty means both files were fine. */
  problems: string[];
  projectRoot: string;
  /**
   * The repo's declared short tag (top-level `projectTag` of the PROJECT file
   * only, home-base-bomy5.7.1), or null when it declares none or declares one
   * that breaks the format — the latter is ALSO named in `problems`, so a bad
   * tag never reads as an absent one (critical rule 7). Display code wants
   * `resolveRepoTag`, which adds the folder-name fallback.
   */
  projectTag: string | null;
  /**
   * `componentConfig.thread.quota` (request home-base-ys9t7.5, D5): the
   * spend quota's mode and limits, each field resolved per layer on its own;
   * see quota-knob.ts.
   */
  quota: ResolvedQuotaConfig;
  /**
   * home-base-qx61b.2 R4: the `records.md` rule (file `thread reply` and
   * `thread fyi`) is installed in this repo. Off by default.
   */
  records: boolean;
  /** Which layer decided `records`. */
  recordsSource: ThreadConfigSource;
  /**
   * The configured threads repo, or null for "no layer said" — which is a
   * DISTINCT answer from a path, and is what lets `paths.ts` fall through to
   * its own default instead of treating a missing key as an empty directory.
   */
  repoDir: string | null;
  /** Which layer decided `repoDir`. */
  repoDirSource: ThreadConfigSource;
  /**
   * home-base-eoesm D4: the status-report mod shows Justin the report and
   * saves it, in a session where the mod wrote its marker (mod-report.ts
   * reportByModMode). Off by default.
   */
  reportByMod: boolean;
  /** Which layer decided `reportByMod`. */
  reportByModSource: ThreadConfigSource;
  /**
   * home-base-6ujwi D9: `thread request` writes the message of Justin's that
   * led to the request into its bead. Off by default.
   */
  requestMessage: boolean;
  /** Which layer decided `requestMessage`. */
  requestMessageSource: ThreadConfigSource;
  /**
   * Whether capture files a session bead in the repo and injects the
   * prompt-time line, and `thread request` / `thread title` work (status report
   * v4, home-base-vzwbj.4.1). The RAW knob: the hook only runs when
   * `captureActive` is true as well.
   */
  /**
   * `componentConfig.thread.runApproved` (home-base-vy95a.17.1): whether
   * `thread run-approved` may run here at all. Default off; see
   * run-approved-knob.ts.
   */
  runApproved: ResolvedRunApprovedConfig;
  sessionBeads: boolean;
  /** Which layer decided `sessionBeads`. */
  sessionBeadsSource: ThreadConfigSource;
  /**
   * home-base-jj6lf.6: how the per-prompt `[thread]` line is spelled, `full`
   * (default, the line as before) or `short`. A misspelled value is NAMED in
   * `problems` and ignored.
   */
  sessionLine: ThreadSessionLineForm;
  /** Which layer decided `sessionLine`. */
  sessionLineSource: ThreadConfigSource;
  /** Which layer decided `enabled`. */
  source: ThreadConfigSource;
  /**
   * `componentConfig.thread.spawn` (home-base-11ya7.9): whether `thread
   * spawn` may run in this repo at all. Default off; see spawn-knob.ts.
   */
  spawn: ResolvedSpawnConfig;
  /**
   * The request stage ladder, in order (home-base-vzwbj.4.3): what `thread
   * stage` accepts and Part 1 ranks. A layer whose value is not a non-empty
   * list of distinct non-empty strings is NAMED in `problems` and ignored.
   */
  stages: readonly string[];
  /** Which layer decided `stages`. */
  stagesSource: ThreadConfigSource;
  /**
   * home-base-kwand.1 (epic D8): `thread tabs record` writes tab records. On by
   * default; false makes it write nothing.
   */
  tabRecord: boolean;
  /** Which layer decided `tabRecord`. */
  tabRecordSource: ThreadConfigSource;
  /**
   * Whether `thread status` asks the session to keep its title a summary of
   * the whole conversation, and the title-set time is recorded
   * (home-base-ys9t7.9.1). Off by default.
   */
  titleSummary: boolean;
  /** Which layer decided `titleSummary`. */
  titleSummarySource: ThreadConfigSource;
  /**
   * home-base-5igc3.97 D3: `componentConfig.thread.tracker`, which tracker
   * holds this repo's beads: "br" (default) or "bd". Read only for a `.beads/`
   * with no *.db (src/beads/tracker-knob.ts); a br repo never reads it.
   */
  tracker: ThreadTracker;
  /** Which layer decided `tracker`. */
  trackerSource: ThreadConfigSource;
  /**
   * Why `tracker` could still be "bd" although it resolved to the default: a
   * config file could not be read, or a layer's value was not "br" or "bd".
   * null when the default is a measured "no layer chose".
   */
  trackerUnknown: string | null;
  /**
   * home-base-5igc3.124 TL8: reports print each question's link into the
   * Triage app. On by default; the user file turns it off everywhere.
   */
  triageLinks: boolean;
  /** Which layer decided `triageLinks`. */
  triageLinksSource: ThreadConfigSource;
  /**
   * home-base-7761p.23: `thread status` saves its block and the Stop hook sends
   * a session back once when its reply's block differs. Independent of
   * `enforce`. Off by default.
   */
  trimGuard: boolean;
  /** Which layer decided `trimGuard`. */
  trimGuardSource: ThreadConfigSource;
  /**
   * `componentConfig.thread.tryCheck` (home-base-5igc3.139.1): whether `thread
   * ask` refuses a P0 that only asks Justin to try finished work. Default off;
   * see try-check-knob.ts.
   */
  tryCheck: ResolvedTryCheckConfig;
  /**
   * home-base-jm5kg.18: the workspace description lists the chain's requests
   * and the workspace name is the overarching request's short label. Off by
   * default.
   */
  workspaceDescription: boolean;
  /** Which layer decided `workspaceDescription`. */
  workspaceDescriptionSource: ThreadConfigSource;
  // NO `startOnSessionStart`. It is DEPRECATED (home-base-39co9 D2) and gates
  // nothing, so it is not resolved at all: a resolved field nobody reads would
  // look like a live switch. Configs carrying it still parse — sdk-config.ts
  // keeps the key in the schema and `config schema` names it deprecated.
}

/**
 * Read one boolean out of `componentConfig.thread`.
 *
 * Returns null for "this layer says nothing", which is a DISTINCT answer from
 * `false` — the layering below depends on the difference, and collapsing them
 * would make an absent user file read as an explicit "off" that a project file
 * then has to argue with.
 */
function threadSectionIn(config: unknown): Record<string, unknown> | null {
  if (config == null || typeof config !== 'object') return null;
  const componentConfig = (config as {componentConfig?: unknown})
    .componentConfig;
  if (componentConfig == null || typeof componentConfig !== 'object')
    return null;
  const section = (componentConfig as Record<string, unknown>)[
    THREAD_CONFIG_KEY
  ];
  if (section == null || typeof section !== 'object') return null;
  return section as Record<string, unknown>;
}

function threadFlagIn(config: unknown, key: string): boolean | null {
  const section = threadSectionIn(config);
  if (section == null) return null;
  const value = section[key];
  return typeof value === 'boolean' ? value : null;
}

/** One string out of `componentConfig.thread`. Empty string counts as absent. */
function threadStringIn(config: unknown, key: string): string | null {
  const section = threadSectionIn(config);
  if (section == null) return null;
  const value = section[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** DEFAULT ← user file ← project file. */
export function resolveThreadConfig(
  options: {cwd?: string; env?: EnvLike} = {},
): ResolvedThreadConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const projectRoot = findProjectRoot(cwd);

  const user = readUserConfig(env);
  const project = readProjectConfig(projectRoot);

  const problems: string[] = [];
  if (isConfigProblem(user)) problems.push(describeConfigOutcome(user));
  if (isConfigProblem(project)) problems.push(describeConfigOutcome(project));

  const layers: {config: unknown; name: ThreadConfigSource}[] = [];
  if (user.status === 'ok') layers.push({config: user.config, name: 'user'});
  if (project.status === 'ok')
    layers.push({config: project.config, name: 'project'});

  function resolveFlag(
    key: string,
    fallback: boolean,
  ): {source: ThreadConfigSource; value: boolean} {
    let value = fallback;
    let source: ThreadConfigSource = 'default';
    for (const layer of layers) {
      const read = threadFlagIn(layer.config, key);
      if (read != null) {
        value = read;
        source = layer.name;
      }
    }
    return {source, value};
  }

  const enabled = resolveFlag('enabled', THREAD_DEFAULT_ENABLED);
  const autoCommit = resolveFlag('autoCommit', THREAD_DEFAULT_AUTO_COMMIT);
  const autoPush = resolveFlag('autoPush', THREAD_DEFAULT_AUTO_PUSH);
  const enforce = resolveFlag('enforce', THREAD_DEFAULT_ENFORCE);
  const capture = resolveFlag('capture', THREAD_DEFAULT_CAPTURE);
  const sessionBeads = resolveFlag(
    'sessionBeads',
    THREAD_DEFAULT_SESSION_BEADS,
  );
  const nudge = resolveFlag('nudge', THREAD_DEFAULT_NUDGE);
  const nameWorkspaces = resolveFlag(
    'nameWorkspaces',
    THREAD_DEFAULT_NAME_WORKSPACES,
  );
  const titleSummary = resolveFlag(
    'titleSummary',
    THREAD_DEFAULT_TITLE_SUMMARY,
  );
  const records = resolveFlag('records', THREAD_DEFAULT_RECORDS);
  const requestMessage = resolveFlag(
    'requestMessage',
    THREAD_DEFAULT_REQUEST_MESSAGE,
  );
  const triageLinks = resolveFlag('triageLinks', THREAD_DEFAULT_TRIAGE_LINKS);
  const trimGuard = resolveFlag('trimGuard', THREAD_DEFAULT_TRIM_GUARD);
  const defaultUsedPrompt = resolveFlag(
    'defaultUsedPrompt',
    THREAD_DEFAULT_DEFAULT_USED_PROMPT,
  );
  const doneClosesCarried = resolveFlag(
    'doneClosesCarried',
    THREAD_DEFAULT_DONE_CLOSES_CARRIED,
  );
  const compactQuestions = resolveFlag(
    'compactQuestions',
    THREAD_DEFAULT_COMPACT_QUESTIONS,
  );
  const workspaceDescription = resolveFlag(
    'workspaceDescription',
    THREAD_DEFAULT_WORKSPACE_DESCRIPTION,
  );
  const fullReportCommand = resolveFlag(
    'fullReportCommand',
    THREAD_DEFAULT_FULL_REPORT_COMMAND,
  );
  const chainNames = resolveFlag('chainNames', THREAD_DEFAULT_CHAIN_NAMES);
  const draftsScanHook = resolveFlag(
    'draftsScanHook',
    THREAD_DEFAULT_DRAFTS_SCAN_HOOK,
  );
  const tabRecord = resolveFlag('tabRecord', THREAD_DEFAULT_TAB_RECORD);
  const reportByMod = resolveFlag('reportByMod', THREAD_DEFAULT_REPORT_BY_MOD);

  // `render` is the one NESTED block in the thread section, so it needs its own
  // walk rather than `resolveFlag`'s. Same layering: default, then user, then
  // project, with "this layer says nothing" kept distinct from an explicit
  // false — collapsing them would make an absent user file read as a deliberate
  // "off" that the project file then has to argue with.
  let emojiHeader = THREAD_DEFAULT_EMOJI_HEADER;
  let emojiHeaderSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const section = threadSectionIn(layer.config);
    const render = section?.render;
    if (render == null || typeof render !== 'object') continue;
    const value = (render as Record<string, unknown>).emojiHeader;
    if (typeof value !== 'boolean') continue;
    emojiHeader = value;
    emojiHeaderSource = layer.name;
  }

  let repoDir: string | null = null;
  let repoDirSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const read = threadStringIn(layer.config, 'repoDir');
    if (read != null) {
      repoDir = read;
      repoDirSource = layer.name;
    }
  }

  let answerUi: ThreadAnswerUi = THREAD_DEFAULT_ANSWER_UI;
  let answerUiSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const read = threadStringIn(layer.config, 'answerUi');
    if (read == null) continue;
    if (!isThreadAnswerUi(read)) {
      // A misspelled UI is NAMED, not shrugged off: a knob that reads as the
      // default because of a typo is exactly the silent-shaped failure rule 6 is
      // about, and this one decides which editor Justin types five paragraphs
      // into.
      problems.push(
        `componentConfig.thread.answerUi in the ${layer.name} config is ${JSON.stringify(read)}, which is not one of ${THREAD_ANSWER_UIS.join(', ')} — ignoring it and using ${THREAD_DEFAULT_ANSWER_UI}.`,
      );
      continue;
    }
    answerUi = read;
    answerUiSource = layer.name;
  }

  // D-WEB (home-base-yukaf.11): named and ignored when misspelled, like
  // answerUi, so a typo never silently picks the other dashboard.
  let dashboardUi: ThreadDashboardUi = THREAD_DEFAULT_DASHBOARD_UI;
  let dashboardUiSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const value = threadSectionIn(layer.config)?.dashboardUi;
    if (value === undefined) continue;
    if (!isThreadDashboardUi(value)) {
      problems.push(
        `componentConfig.thread.dashboardUi in the ${layer.name} config is ${JSON.stringify(value)}, which is not one of ${THREAD_DASHBOARD_UIS.join(', ')} — ignoring it and using ${dashboardUi}.`,
      );
      continue;
    }
    dashboardUi = value;
    dashboardUiSource = layer.name;
  }

  // home-base-5igc3.97 D3: which tracker holds this repo's beads. Named and
  // ignored when misspelled, like dashboardUi; `trackerUnknown` says so too,
  // with an unreadable layer, because either may hide a "bd".
  let tracker: ThreadTracker = THREAD_DEFAULT_TRACKER;
  let trackerSource: ThreadConfigSource = 'default';
  const trackerDoubts: string[] = [];
  if (isConfigProblem(user)) trackerDoubts.push(describeConfigOutcome(user));
  if (isConfigProblem(project)) {
    trackerDoubts.push(describeConfigOutcome(project));
  }
  for (const layer of layers) {
    const value = threadSectionIn(layer.config)?.tracker;
    if (value === undefined) continue;
    if (!isThreadTracker(value)) {
      const problem = `componentConfig.thread.tracker in the ${layer.name} config is ${JSON.stringify(value)}, which is not one of ${THREAD_TRACKERS.join(', ')} — ignoring it and using ${tracker}.`;
      problems.push(problem);
      trackerDoubts.push(problem);
      continue;
    }
    tracker = value;
    trackerSource = layer.name;
  }

  // home-base-jj6lf.6: named and ignored when misspelled, like dashboardUi, so
  // a typo never silently changes what every prompt sends Claude.
  let sessionLine: ThreadSessionLineForm = THREAD_DEFAULT_SESSION_LINE;
  let sessionLineSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const value = threadSectionIn(layer.config)?.sessionLine;
    if (value === undefined) continue;
    if (!isThreadSessionLineForm(value)) {
      problems.push(
        `componentConfig.thread.sessionLine in the ${layer.name} config is ${JSON.stringify(value)}, which is not one of ${THREAD_SESSION_LINE_FORMS.join(', ')} — ignoring it and using ${sessionLine}.`,
      );
      continue;
    }
    sessionLine = value;
    sessionLineSource = layer.name;
  }

  // The stage ladder (home-base-vzwbj.4.3). A malformed list is NAMED and
  // ignored like answerUi: a ladder that silently fell back would refuse every
  // stage Justin configured, with nothing saying why.
  let stages: readonly string[] = THREAD_DEFAULT_STAGES;
  let stagesSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const value = threadSectionIn(layer.config)?.stages;
    if (value === undefined) continue;
    const ok =
      Array.isArray(value) &&
      value.length > 0 &&
      value.every(
        (entry) =>
          typeof entry === 'string' &&
          /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry),
      ) &&
      new Set(value).size === value.length;
    if (!ok) {
      problems.push(
        `componentConfig.thread.stages in the ${layer.name} config is ${JSON.stringify(value)}, which is not a non-empty list of distinct plain names (letters, digits, . _ -) — ignoring it and using ${stages.join(', ')}.`,
      );
      continue;
    }
    stages = value as string[];
    stagesSource = layer.name;
  }

  // D-PINS (home-base-yukaf.9): a later layer REPLACES the list (no merge),
  // like `stages`; a malformed one is named and ignored.
  let pinnedProjects: readonly string[] = THREAD_DEFAULT_PINNED_PROJECTS;
  let pinnedProjectsSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const value = threadSectionIn(layer.config)?.pinnedProjects;
    if (value === undefined) continue;
    const ok =
      Array.isArray(value) &&
      value.every((entry) => typeof entry === 'string' && entry.trim() !== '');
    if (!ok) {
      problems.push(
        `componentConfig.thread.pinnedProjects in the ${layer.name} config is ${JSON.stringify(value)}, which is not a list of repo folder names — ignoring it and using ${JSON.stringify(pinnedProjects)}.`,
      );
      continue;
    }
    pinnedProjects = value as string[];
    pinnedProjectsSource = layer.name;
  }

  // home-base-yukaf.22: a later layer replaces it; a value --since would
  // refuse is named and ignored, so a typo never silently changes the window.
  let openSince = THREAD_DEFAULT_OPEN_SINCE;
  let openSinceSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const value = threadSectionIn(layer.config)?.openSince;
    if (value === undefined) continue;
    const parsed =
      typeof value === 'string' ? parseSince(value) : {kind: 'bad' as const};
    if (parsed.kind !== 'ok') {
      problems.push(
        `componentConfig.thread.openSince in the ${layer.name} config is ${JSON.stringify(value)}, which is not a number and h, d or w (like 24h, 3d, 2w) — ignoring it and using ${openSince}.`,
      );
      continue;
    }
    openSince = parsed.text;
    openSinceSource = layer.name;
  }

  // K12: a misspelled mode is NAMED and ignored, exactly like answerUi — a
  // refusal experiment that silently reads as off would be invisible.
  let enforceMode: ThreadEnforceMode = THREAD_DEFAULT_ENFORCE_MODE;
  let enforceModeSource: ThreadConfigSource = 'default';
  let enforceMinTurnMinutes = THREAD_DEFAULT_ENFORCE_MIN_TURN_MINUTES;
  let enforceMinTurnMinutesSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    const section = threadSectionIn(layer.config);
    const mode = section?.enforceMode;
    if (mode !== undefined) {
      if (isThreadEnforceMode(mode)) {
        enforceMode = mode;
        enforceModeSource = layer.name;
      } else {
        problems.push(
          `componentConfig.thread.enforceMode in the ${layer.name} config is ${JSON.stringify(mode)}, which is not one of ${THREAD_ENFORCE_MODES.join(', ')} — ignoring it and using ${enforceMode}.`,
        );
      }
    }
    const minutes = section?.enforceMinTurnMinutes;
    if (minutes !== undefined) {
      if (
        typeof minutes === 'number' &&
        Number.isFinite(minutes) &&
        minutes > 0
      ) {
        enforceMinTurnMinutes = minutes;
        enforceMinTurnMinutesSource = layer.name;
      } else {
        problems.push(
          `componentConfig.thread.enforceMinTurnMinutes in the ${layer.name} config is ${JSON.stringify(minutes)}, which is not a positive number — ignoring it and using ${enforceMinTurnMinutes}.`,
        );
      }
    }
  }

  // epic home-base-mbnjv C1: the handoff block, field by field, with its own
  // problems (a bad value is named and ignored, like enforceMode above).
  const handoff = resolveHandoffConfig(
    layers.map((layer) => ({
      name: layer.name,
      section: threadSectionIn(layer.config)?.handoff,
    })),
    problems,
  );

  // home-base-ys9t7.5 D5: the quota block, field by field, the same way.
  const quota = resolveQuotaConfig(
    layers.map((layer) => ({
      name: layer.name,
      section: threadSectionIn(layer.config)?.quota,
    })),
    problems,
  );

  // home-base-11ya7.9: who may run `thread spawn`, the same way.
  const spawn = resolveSpawnConfig(
    layers.map((layer) => ({
      name: layer.name,
      section: threadSectionIn(layer.config)?.spawn,
    })),
    problems,
  );

  // home-base-vy95a.17.1: whether `thread run-approved` may run, the same way.
  const runApproved = resolveRunApprovedConfig(
    layers.map((layer) => ({
      name: layer.name,
      section: threadSectionIn(layer.config)?.runApproved,
    })),
    problems,
  );

  // home-base-8etk4.1: whether `thread ask` checks a P0 for a permission that
  // needs no asking. A file that could not be read is handed on as such, not
  // left out, because the check must say when it could not read its switch.
  // home-base-8etk4.4: the switch of the pop-up check is read the same way.
  // home-base-5igc3.127.3: and that of the change check.
  // home-base-5igc3.139.1: and that of the try check.
  const checkLayers = (
    key: 'changeCheck' | 'permissionCheck' | 'popupCheck' | 'tryCheck',
  ) =>
    [
      {name: 'user' as const, outcome: user},
      {name: 'project' as const, outcome: project},
    ].map(({name, outcome}) =>
      isConfigProblem(outcome)
        ? {name, unreadable: describeConfigOutcome(outcome)}
        : {
            name,
            section:
              outcome.status === 'ok'
                ? threadSectionIn(outcome.config)?.[key]
                : undefined,
          },
    );
  const permissionCheck = resolvePermissionCheckConfig(
    checkLayers('permissionCheck'),
    problems,
  );
  const changeCheck = resolveChangeCheckConfig(
    checkLayers('changeCheck'),
    problems,
  );
  const tryCheck = resolveTryCheckConfig(checkLayers('tryCheck'), problems);
  const popupCheck = resolvePopupCheckConfig(
    checkLayers('popupCheck'),
    problems,
  );

  // home-base-qzftf.42.1: whether `thread continue-request` may write, the
  // same way (only the user file can turn it on).
  const continueOnAnswers = resolveContinueOnAnswersConfig(
    layers.map((layer) => ({
      name: layer.name,
      value: threadSectionIn(layer.config)?.continueOnAnswers,
    })),
    problems,
  );

  // home-base-5pvrz.2 (epic D6): the estimates ledger's switch, the same way.
  const budget = resolveBudgetConfig(
    layers.map((layer) => ({
      name: layer.name,
      section: threadSectionIn(layer.config)?.budget,
    })),
    problems,
  );

  // home-base-bomy5.7.1: the project file only — a user-level tag would put
  // one tag on every repo. A bad value is NAMED and ignored, like `stages`.
  let projectTag: string | null = null;
  if (project.status === 'ok') {
    const declared = (project.config as {projectTag?: unknown}).projectTag;
    if (declared !== undefined) {
      if (typeof declared === 'string' && PROJECT_TAG_FORMAT.test(declared)) {
        projectTag = declared;
      } else {
        problems.push(
          `projectTag in ${project.path} is ${JSON.stringify(declared)}, which is not 1 to 12 characters from A-Z, 0-9 and "-" — ignoring it and naming sessions after the repo folder.`,
        );
      }
    }
  }

  return {
    answerUi,
    answerUiSource,
    autoCommit: autoCommit.value,
    autoCommitSource: autoCommit.source,
    autoPush: autoPush.value,
    autoPushSource: autoPush.source,
    budget,
    capture: capture.value,
    captureActive: enabled.value && capture.value,
    captureSource: capture.source,
    chainNames: chainNames.value,
    chainNamesSource: chainNames.source,
    changeCheck,
    compactQuestions: compactQuestions.value,
    compactQuestionsSource: compactQuestions.source,
    continueOnAnswers,
    dashboardUi,
    dashboardUiSource,
    defaultUsedPrompt: defaultUsedPrompt.value,
    defaultUsedPromptSource: defaultUsedPrompt.source,
    doneClosesCarried: doneClosesCarried.value,
    doneClosesCarriedSource: doneClosesCarried.source,
    draftsScanHook: draftsScanHook.value,
    draftsScanHookSource: draftsScanHook.source,
    emojiHeader,
    emojiHeaderSource,
    enabled: enabled.value,
    enforce: enforce.value,
    enforceMinTurnMinutes,
    enforceMinTurnMinutesSource,
    enforceMode,
    enforceModeSource,
    enforceSource: enforce.source,
    fullReportCommand: fullReportCommand.value,
    fullReportCommandSource: fullReportCommand.source,
    handoff,
    nameWorkspaces: nameWorkspaces.value,
    nameWorkspacesSource: nameWorkspaces.source,
    nudge: nudge.value,
    nudgeSource: nudge.source,
    openSince,
    openSinceSource,
    permissionCheck,
    pinnedProjects,
    pinnedProjectsSource,
    popupCheck,
    problems,
    projectRoot,
    projectTag,
    quota,
    records: records.value,
    recordsSource: records.source,
    repoDir,
    repoDirSource,
    reportByMod: reportByMod.value,
    reportByModSource: reportByMod.source,
    requestMessage: requestMessage.value,
    requestMessageSource: requestMessage.source,
    runApproved,
    sessionBeads: sessionBeads.value,
    sessionBeadsSource: sessionBeads.source,
    sessionLine,
    sessionLineSource,
    source: enabled.source,
    spawn,
    stages,
    stagesSource,
    tabRecord: tabRecord.value,
    tabRecordSource: tabRecord.source,
    titleSummary: titleSummary.value,
    titleSummarySource: titleSummary.source,
    tracker,
    trackerSource,
    trackerUnknown:
      trackerSource === 'default' && trackerDoubts.length > 0
        ? trackerDoubts.join(' ')
        : null,
    triageLinks: triageLinks.value,
    triageLinksSource: triageLinks.source,
    trimGuard: trimGuard.value,
    trimGuardSource: trimGuard.source,
    tryCheck,
    workspaceDescription: workspaceDescription.value,
    workspaceDescriptionSource: workspaceDescription.source,
  };
}

/**
 * The repo's PRIMARY checkout for a session checkout (home-base-bomy5.7.2),
 * found without spawning git:
 *   1. a path containing "/.claude/worktrees/" → the prefix before it (a pure
 *      string rule, so it also works for a worktree that is gone; shared with
 *      the beads DB resolver in src/claude-worktree-path.ts);
 *   2. a checkout whose `.git` is a FILE reading
 *      `gitdir: <primary>/.git/worktrees/<name>` → `<primary>`;
 *   3. otherwise the checkout itself.
 *
 * Rule 3 also covers "could not tell" (no `.git`, an unreadable one, a gitdir
 * that is a submodule's or a bare repo's): the tag then comes from the
 * checkout's own config, which is what it did before this rule existed. The
 * answer only picks which config file names the tag; nothing decides safety
 * from it.
 */
export function primaryCheckoutOf(checkout: string): string {
  const fromPath = primaryOfClaudeWorktreePath(checkout);
  if (fromPath != null) return fromPath;
  const dotGit = join(checkout, '.git');
  let text: string;
  try {
    if (!statSync(dotGit).isFile()) return checkout;
    text = readFileSync(dotGit, 'utf8');
  } catch {
    return checkout;
  }
  const match = /^gitdir:\s*(.+?)\s*$/m.exec(text);
  if (match?.[1] == null) return checkout;
  const gitdir = resolve(checkout, match[1]);
  const worktrees = dirname(gitdir);
  const common = dirname(worktrees);
  if (basename(worktrees) !== 'worktrees' || basename(common) !== '.git') {
    return checkout;
  }
  return dirname(common);
}

/**
 * One directory's declared `projectTag` (null: none, invalid, or no such
 * directory), read once per directory when `cache` is given.
 */
function declaredTagAt(
  dir: string,
  env: EnvLike | undefined,
  cache: Map<string, string | null> | undefined,
): string | null {
  if (cache?.has(dir) === true) return cache.get(dir) ?? null;
  const declared = existsSync(dir)
    ? resolveThreadConfig({cwd: dir, env}).projectTag
    : null;
  cache?.set(dir, declared);
  return declared;
}

/**
 * The tag a session's name starts with (home-base-bomy5.7.1), read from THAT
 * session's repo — never the caller's, so a cross-repo inbox shows each repo's
 * own tag. In order:
 *   1. the `projectTag` of the repo's PRIMARY checkout (`primaryCheckoutOf`,
 *      home-base-bomy5.7.2): one tag per project, so a worktree that branched
 *      before the tag was committed still shows it;
 *   2. the `projectTag` of the session's own checkout, when the primary
 *      declares none (or is gone, or declares an invalid one);
 *   3. the repo folder name uppercased.
 * An invalid tag is skipped at its step and is also a config problem, which
 * `resolveThreadConfig` names. Null only when the repo itself is unknown.
 *
 * `cache` (one inbox build's, keyed by directory) reads each primary's config
 * once however many sessions share it.
 */
export function resolveRepoTag(input: {
  cache?: Map<string, string | null>;
  checkout: string | null;
  env?: EnvLike;
  repo: string;
}): string;
export function resolveRepoTag(input: {
  cache?: Map<string, string | null>;
  checkout: string | null;
  env?: EnvLike;
  repo: string | null;
}): string | null;
export function resolveRepoTag(input: {
  cache?: Map<string, string | null>;
  checkout: string | null;
  env?: EnvLike;
  repo: string | null;
}): string | null {
  if (input.repo == null) return null;
  if (input.checkout != null) {
    const primary = primaryCheckoutOf(input.checkout);
    const dirs =
      primary === input.checkout ? [primary] : [primary, input.checkout];
    for (const dir of dirs) {
      const declared = declaredTagAt(dir, input.env, input.cache);
      if (declared != null) return declared;
    }
  }
  return input.repo.toUpperCase();
}

/**
 * The wrap-up threshold the report header shows beside the token count (D19).
 *
 * REUSES usage-check's own read and resolver rather than re-reading the files
 * (home-base-o5atv.1.1 D8): the threshold comes from two files layered field by
 * field, is folded into a ladder, can be switched off per repo with 0, and
 * inherits through null. That is four places for a second implementation to
 * disagree, and the number is about to be printed next to a measurement as
 * though it were one. `env` decides where the user file is looked up, so tests
 * inject XDG_CONFIG_HOME.
 *
 * NULL IS A REAL ANSWER: usage-check is not installed in many repos, and where
 * it is, no file may name a number. Null means "no threshold is configured",
 * so the header prints `497k` with no second number — never `497k / 0`, which
 * would read as a budget that has been blown.
 *
 * The role is `session`, not `player`: a thread report is written by the main
 * session at its wrap-up. A dispatched subagent inherits its parent's session id
 * and never writes a thread of its own (the status-report rule says so
 * explicitly), so there is no case here where the player budget is the right
 * one.
 */
export function resolveReportWrapUpAt(
  projectRoot: string,
  env: EnvLike = process.env,
): number | null {
  const layers = readUsageCheckLayers(projectRoot, env);
  if (layers.status === 'off') return null;
  return resolveUsageCheckConfig(layers.config, 'session')?.wrapUpAt ?? null;
}
