/**
 * The justin-sdk config layer (home-base-uxwc D2 + D9).
 *
 * TWO files, one shape for the part they share:
 *
 *  - PROJECT: `<projectRoot>/justin-sdk.config.json`, committed, per-repo.
 *    Written by base-setup and the component installers.
 *  - USER: `$XDG_CONFIG_HOME/justin-sdk/config.json` (default
 *    `~/.config/justin-sdk/config.json`), not committed, applies everywhere.
 *    Justin's reason for it (2026-09-09): health-notice knobs are being felt
 *    out, and he does not want to tweak them repo by repo.
 *
 * Validation is LOOSE ON PURPOSE (`z.looseObject` everywhere): an unknown key
 * is always allowed, so a config written by a NEWER SDK never makes an older
 * one complain. A key that IS known but carries the wrong type is a violation,
 * because that one silently changes behaviour.
 *
 * This module deliberately imports nothing but node builtins and zod. The
 * installers (`setup-helpers`) drag in real machinery, and the hot-path hooks
 * (`time-check`, `usage-check`) must never pay for this import at all — they
 * keep their own hand-rolled readers.
 */

import {readFileSync} from 'fs';
import {join, resolve} from 'path';
import {z} from 'zod';

import {coreConfigNames} from './component-registry';
import {FILE_AUDIT_ENABLED_DEFAULT} from './file-audit/audit';
import {
  HEALTH_NOTICES_ENV_VAR,
  PROJECT_CONFIG_FILENAME,
  xdgConfigHome,
} from './health-notices';
import {HOOK_DISPATCH_DEFAULT} from './hook-entries';
import {ONE_LINE_MIRROR_DEFAULT} from './hook-output';
import {
  FULL_TS_CHECK_EVERY_HOURS_DEFAULT,
  TS_CHECK_IN_HOOK_DEFAULT,
  TS_CHECK_ON_COMMIT_DEFAULT,
} from './pre-commit-ts-check/defaults';
import {QUIET_SESSION_NOTICE_DEFAULT} from './quiet/hook';
import {sdkRunAtProjectRoot} from './sdk-invocation';
import {
  BUDGET_DEFAULTS,
  HANDOFF_DEFAULTS,
  HANDOFF_PERMISSION_MODES,
  HANDOFF_PREDECESSOR_MODES,
  PACING_DEFAULTS,
  QUOTA_DEFAULTS,
  QUOTA_MODES,
  SPAWN_DEFAULTS,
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
  THREAD_DEFAULT_TRIAGE_LINKS,
  THREAD_DEFAULT_TRIM_GUARD,
  THREAD_DEFAULT_WORKSPACE_DESCRIPTION,
  THREAD_SESSION_LINE_FORMS,
} from './thread/defaults';
import {readTextMemoized} from './thread/file-memo';
import {TIME_CHECK_DEFAULTS} from './time-check';
import {
  LOCAL_INSTALL_DEFAULT_BRANCH,
  LOCAL_INSTALL_SHAPE,
} from './tool-install/local-install-config';
import {TOOL_INSTALLS_SESSION_NOTICE_DEFAULT} from './tool-install/session-notice';
import {TOOL_SUMMARIES_ENABLED_DEFAULT} from './tool-summaries';
import {isAbsent} from './tree-walk';
import {USAGE_CHECK_DEFAULTS} from './usage-check';

/** Environment as this module consumes it — `process.env` is assignable. */
export type EnvLike = Record<string, string | undefined>;

/**
 * Three names that live in health-notices.ts and are re-exported here, so this
 * module stays the one place a caller has to look for config names. None can be
 * DEFINED here: the code that needs them earliest — the middleware's walk up to
 * the repo root, its read of the user config, and the env that silences CHILD
 * justin-sdk processes (`sweep`'s gates, the doctor heartbeat) — is on cli.ts's
 * eager import graph, and importing this module would put zod back on the hot
 * path.
 *
 * `PROJECT_CONFIG_FILENAME` is the per-repo config file, at the project root.
 * `xdgConfigHome` resolves `$XDG_CONFIG_HOME`, or `$HOME/.config`, from an
 * injected env so tests never touch the real `~/.config`.
 */
export {HEALTH_NOTICES_ENV_VAR, PROJECT_CONFIG_FILENAME, xdgConfigHome};

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Absolute path to the user-level config file. */
export function userConfigPath(env: EnvLike = process.env): string {
  return join(xdgConfigHome(env), 'justin-sdk', 'config.json');
}

/** Absolute path to a project's config file. */
export function projectConfigPath(projectRoot: string): string {
  return resolve(projectRoot, PROJECT_CONFIG_FILENAME);
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

/** The four notice tiers (D1). Kept as data so callers can enumerate them. */
export const PROMPT_TIERS = [1, 2, 3, 4] as const;

export type PromptTier = (typeof PROMPT_TIERS)[number];

/**
 * The tier scale is explained ONCE, on the `healthNotices` block itself: this
 * line appears beside four different keys, and repeating the whole thing four
 * times crowded out every other description in `config schema` (uxwc.5 F12e).
 */
const promptTierSchema = z
  .literal([...PROMPT_TIERS])
  .describe(
    'How loudly this notice may speak: 1 never … 4 every eligible command (scale on healthNotices).',
  );

const sdkVersionKindSchema = z
  .looseObject({
    promptTier: promptTierSchema.optional(),
    throttleMinutes: z
      .number()
      .nonnegative()
      .optional()
      .describe(
        'Minimum minutes between two notices about this kind of bump, per repo. 0 means never throttle.',
      ),
  })
  .describe('Tier and throttle for one kind of version bump.');

/**
 * The `healthNotices` block. IDENTICAL in both files — the user file sets the
 * baseline for every repo, the project file overrides it for one (D2).
 *
 * Every field is optional HERE and present in the RESOLVED type: absence means
 * "inherit", so a repo that names one knob keeps tracking the defaults for the
 * rest instead of freezing a copy of them.
 */
export const healthNoticesSchema = z
  .looseObject({
    doctor: z
      .looseObject({
        intervalMinutes: z
          .number()
          .positive()
          .optional()
          .describe(
            'Minimum minutes between two heartbeat doctor runs for one repo.',
          ),
        promptTier: promptTierSchema.optional(),
        showOnPass: z
          .boolean()
          .optional()
          .describe(
            'Print a one-line summary when the heartbeat run is all-green. Failures are always printed.',
          ),
        warnOncePerChange: z
          .boolean()
          .optional()
          .describe(
            'At session start, print a doctor warning once per repo until its text changes or it resolves, then one line naming it. Errors always print, and `doctor` run by hand always prints everything.',
          ),
      })
      .optional()
      .describe('The doctor heartbeat: doctor run on a cadence, on stderr.'),
    enabled: z
      .boolean()
      .optional()
      .describe(
        'Master switch for every health notice in this scope. false here is exactly as quiet as JUSTIN_SDK_HEALTH_NOTICES=off, and the env kill switch still wins over a true.',
      ),
    sdkVersion: z
      .looseObject({
        checkIntervalMinutes: z
          .number()
          .positive()
          .optional()
          .describe(
            'Minimum minutes between two remote checks for a newer justin-sdk tag. Throttles the NETWORK call, not the notice.',
          ),
        major: sdkVersionKindSchema.optional(),
        minor: sdkVersionKindSchema
          .optional()
          .describe(
            'The fleet is 0.x, so minor is the de-facto breaking tier (D2).',
          ),
        patch: sdkVersionKindSchema.optional(),
      })
      .optional()
      .describe('The "a newer justin-sdk is available" notice.'),
  })
  .describe(
    'Version-upgrade and doctor-heartbeat notices. Set in the user file for every repo; override per repo in the project file. Switched off entirely by JUSTIN_SDK_HEALTH_NOTICES=off, by CI, or by CLAUDE_CODE_REMOTE=true. promptTier is the volume knob throughout, and means: 1 = never; 2 = only when doctor runs; 3 = doctor plus the interactive commands (signal, fix, add, init, setup-env, worktree-new, rules-*, sync-rules); 4 = every command that may print a notice at all — which excludes the hooks (time-check, usage-check, prime), the upgrade commands themselves (update, sweep) and anything with a machine-read stdout contract (justin-loop handoff, skill).',
  );

/**
 * `componentConfig` sections: the ONE place every per-component knob is
 * declared, described, and given the default `justin-sdk config schema` prints
 * (epic home-base-dchjw D3).
 *
 * The defaults are IMPORTED from the component that owns each knob, never
 * retyped here, so there is exactly one definition of each number. They are not
 * zod `.default()`s, deliberately: a parser-filled default would break the
 * DEFAULT ← user file ← project file layering these knobs resolve through —
 * every parsed project file would then carry a value for every key, and a knob
 * set once in the user file could never reach any repo. Absence has to keep
 * meaning "inherit". `DEFAULT_COMPONENT_CONFIG` below is what the renderer
 * prints, and `describeSchemaKeys` walks the two together.
 *
 * Each block stays a LOOSE object: an unknown key is documentation drift, not a
 * violation, and a known key with the wrong type is what doctor reports.
 */
const componentConfigSchema = z
  .looseObject({
    // home-base-n1qy7.15.1: the file-access audit log. Read by hand by the
    // hook (file-audit/audit.ts fileAuditEnabled), never through this schema:
    // the hook runs on every tool call and must not load zod (D7).
    'file-audit': z
      .looseObject({
        enabled: z
          .boolean()
          .optional()
          .describe(
            "Whether `justin-sdk file-audit hook` (PreToolUse, every tool, in every enrolled repo) appends a line to `$XDG_STATE_HOME/claude-file-audit/access.jsonl` for each tool call that names a path outside ~/Dev, each Bash call that runs outside the sandbox, and each payload it cannot read (home-base-n1qy7.15.1). It only logs: it never blocks, asks or changes a call. Absent or true (DEFAULT): on. false in the USER file (`~/.config/justin-sdk/config.json`) turns it off in every repo; false in a repo's justin-sdk.config.json turns it off in that repo. Read by the hook at every call, so a change applies at once; the hook entry stays installed and does nothing while it is off. `justin-sdk file-audit report` summarises the log.",
          ),
      })
      .optional()
      .describe('file-audit: the audit log of file access outside ~/Dev.'),
    // home-base-jj6lf.4 Part A: the one-line hook mirror. Read by hand by
    // hook-output.ts (oneLineMirrorEnabled), never through this schema: it
    // runs on every hook that prints.
    'hook-output': z
      .looseObject({
        oneLineMirror: z
          .boolean()
          .optional()
          .describe(
            'Whether the copy of a hook\'s message that Justin sees (`systemMessage`, the mirror of what Claude is sent) is joined into ONE line when it has 2 to 12 non-empty lines, its lines separated by " · " (home-base-jj6lf.4). Claude Code draws a systemMessage as "<Event> says: <line>", and the Claude iPhone app repeats that prefix on every line; joined, it is read once. A longer message (the SessionStart block, a long report) keeps its lines. What Claude reads (`additionalContext`, a Stop block\'s `reason`) never changes. Absent or false (DEFAULT): every hook message keeps its lines, exactly as before. true in the USER file (`~/.config/justin-sdk/config.json`) turns it on in every repo; a boolean in a repo\'s justin-sdk.config.json wins over the user file in that repo. `JUSTIN_SDK_ONE_LINE_MIRROR=on` or `=off` forces it for one process and its children. Read by every hook at every run, so a change applies at once.',
          ),
      })
      .optional()
      .describe('hook-output: how hook messages are shown to Justin.'),
    // home-base-pp1vx.1.2. Plain string/number, not an enum: gate.ts checks the
    // values and falls back to type-checking every commit, because a schema
    // violation here would drop the whole file, thread knobs included.
    husky: z
      .looseObject({
        fullTsCheckEveryHours: z
          .number()
          .optional()
          .describe(
            'With tsCheckOnCommit "onlyWhenTsStaged": a commit that would skip the type-check runs it anyway when this checkout has no green type-check recorded within this many hours, so every repo still gets a regular full check (Justin 2026-10-26: catch a TS version difference or a missed earlier change). The record is per checkout, in its git dir. 0 or less type-checks every commit.',
          ),
        tsCheckInHook: z
          .boolean()
          .optional()
          .describe(
            'Whether the husky installer puts the SDK\'s type-check block in .husky/pre-commit (home-base-lzvh). Read when `add husky`, `install` or a sweep runs the husky component, not by the hook itself. true: it adds the block (between "# >>> justin-sdk:ts-check" and "# <<< justin-sdk:ts-check") at the top of the hook, or updates it in place, and adds nothing to a hook that already runs its own type check. The block runs `bun run signal-source:TS` through `justin-sdk pre-commit-ts-check` (so tsCheckOnCommit applies) when the repo has a tsconfig.json, and refuses the commit on a type error. false: it adds nothing and updates nothing; a block already in the hook stays until you delete it. Project file only.',
          ),
        tsCheckOnCommit: z
          .string()
          .optional()
          .describe(
            'Whether the .husky/pre-commit type-check runs on every commit (home-base-pp1vx.1.2). Read by `justin-sdk pre-commit-ts-check`, which the hook must call (`bun run justin-sdk pre-commit-ts-check -- npm run ts-check`); a hook that calls the type-check directly ignores it. "always" (DEFAULT): every commit, exactly as before. "onlyWhenTsStaged": skipped, in one printed line, when no staged path can affect type-checking (only .md, .jsonl, .txt, images, .pdf, .gitignore, .prettierignore or .beads/ paths staged); see `justin-sdk pre-commit-ts-check --help`. Any other value type-checks every commit and says so. Project file only.',
          ),
      })
      .optional()
      .describe('husky: the git pre-commit hook.'),
    // home-base-9dcx9.2 D2: a scoping switch, not an experiment knob. Not a
    // component: the block is named for what it reads (job-health.ts).
    'job-health': z
      .looseObject({
        sessionNotice: z
          .boolean()
          .optional()
          .describe(
            'Whether the first-prompt repo-state block (`repo-state --hook`, and session-start when that hook cannot be armed) ends with a section listing the recurring jobs on this Mac that are broken, not running or unchecked, read from the chores health file, with an instruction to raise them in the first reply (home-base-9dcx9.2). true: it does, and adds nothing while every job is fine or chores has never run here. It shows in every mayor session (first prompt `/mayor …`, or the kickoff of a mayor successor) and otherwise once a day, in the first session to start on that local day; the day is recorded in `$XDG_STATE_HOME/justin-sdk/job-health-notice.json`, and `justin-sdk repo-state` typed by hand always shows it and records nothing (home-base-lv87w.2). Absent or false: no section. The health file is machine-wide, so set it in the one repo where you want to hear about it (home-base). Project file only.',
          ),
      })
      .optional()
      .describe(
        'job-health: the broken-recurring-jobs notice at the start of a session.',
      ),
    // home-base-5igc3.100 D3: how `justin-sdk tool install` sets up and checks
    // this repo. Read and checked strictly by tool-install/local-install-
    // config.ts from the commit being installed; the same keys are listed
    // here, loose, so `config schema` and doctor name them.
    'local-install': z
      .looseObject(LOCAL_INSTALL_SHAPE)
      .optional()
      .describe(
        "local-install: how `justin-sdk tool install` installs this repo as a tool under `<data>/<name>/current` (`<data>` is $XDG_DATA_HOME or ~/.local/share), and how `tool upgrade` sets up and checks each new commit (home-base-5igc3.100 D3). Project file only, and read from the commit being installed, so each commit's own setup and check run. A repo without this block is refused by `tool install`.",
      ),
    // Read by `justin-sdk mac-build` through mac-build-config.ts, which checks
    // the values itself (it must stay zod-free: prime.ts gates the component on
    // it). These entries document the keys for `config schema` and give doctor's
    // CONFIG_SCHEMA check their types. No defaults are printed: every key but
    // `configuration` and `variants` is required, and `configuration`'s default
    // depends on the variant. `variants` is a record, which `config schema` prints
    // as one line, so its description has to carry the shape of an entry.
    'mac-build': z
      .looseObject({
        bundleId: z
          .string()
          .optional()
          .describe(
            'REQUIRED. The variant’s bundle identifier (its ios.bundleIdentifier), e.g. "com.jhaa.naturesounds.preview". The ONLY app the install step copies into ~/Applications or replaces there; anything else at that path is refused.',
          ),
        configuration: z
          .enum(['Debug', 'Release'])
          .optional()
          .describe(
            'Optional. The Xcode build configuration. Absent: Debug for the "development" variant (a dev client, which loads its JS from Metro or an EAS update), Release for every other variant (embedded JS, no Metro, no dev launcher).',
          ),
        scheme: z
          .string()
          .optional()
          .describe(
            'REQUIRED. The workspace and scheme Expo generates for the variant (ios/<scheme>.xcworkspace after `APP_VARIANT=<variant> npx expo prebuild`), e.g. "NatureSoundsPreview". Asserted, never inferred from whatever ios/ holds, so a build of the wrong variant fails instead of launching. Also the app’s name in ~/Applications.',
          ),
        variant: z
          .string()
          .optional()
          .describe(
            'REQUIRED. The APP_VARIANT to prebuild and build for the Mac when `--variant` is not given, e.g. "preview" or "development".',
          ),
        variants: z
          .record(
            z.string(),
            z.looseObject({
              bundleId: z.string().optional(),
              configuration: z.enum(['Debug', 'Release']).optional(),
              scheme: z.string().optional(),
            }),
          )
          .optional()
          .describe(
            'Optional. The other variants `justin-sdk mac-build --variant <name>` can build, by APP_VARIANT name, e.g. {"development": {"scheme": "NatureSoundsDev", "bundleId": "com.jhaa.naturesounds.dev"}}. Each entry REQUIRES "scheme" and "bundleId", which mean what they mean at the top level. Its optional "configuration" follows that entry’s variant when absent, never the top-level value. A broken entry stops every build, even of another variant; a key equal to the top-level "variant" is refused (two sources for one variant); and a name in neither place is an error that shows the JSON to add, never a build of the default.',
          ),
      })
      .optional()
      .describe(
        'mac-build: which variants `justin-sdk mac-build` builds as a Mac (Designed for iPad) app (home-base-0jeya.1). Set in the project file only. Its presence is also what makes the mac-build component apply to the repo.',
      ),
    // home-base-9uobg D25: quiet mode's session notice. Read by hand by the
    // hook (quiet/hook.ts quietSessionNoticeEnabled), never through this
    // schema: the hook runs on every prompt and tool batch and must not load
    // zod (D17).
    quiet: z
      .looseObject({
        sessionNotice: z
          .boolean()
          .optional()
          .describe(
            "Whether `justin-sdk quiet hook` (UserPromptSubmit and PostToolBatch, in every enrolled repo) tells each Claude Code session, once per episode, that quiet mode is on (so a paused command is not mistaken for a hang), that it passed its time limit and is still on, that it ended and which of this session's commands were paused, or that its state file cannot be read (epic home-base-9uobg D17 to D22). It reads `$XDG_STATE_HOME/quiet/` (`QUIET_STATE_DIR` overrides) and prints nothing when there is no state file. Absent or true (DEFAULT): on. false in the USER file (`~/.config/justin-sdk/config.json`) silences it in every repo; false in a repo's justin-sdk.config.json silences it in that repo. Read by the hook at every run, so a change applies at once; the hook entries stay installed and do nothing while it is off.",
          ),
      })
      .optional()
      .describe("quiet: quiet mode's notice to each Claude Code session."),
    thread: z
      .looseObject({
        answerUi: z
          .enum(['classic', 'ink', 'web'])
          .optional()
          .describe(
            'Which UI `thread answer` opens (home-base-p1uj.12). DEFAULT "web": a local page on 127.0.0.1 with one textarea per ask, autosaved to disk on every keystroke burst, where no key can discard text and Enter is a newline. "classic" is the original readline walk — keep it for the iOS remote-control flow, which cannot reach a localhost page. "ink" is accepted and REFUSED in one line: the spike measured it and found no maintained multi-line editor for Ink (ink-text-input is single-line; the multi-line packages are pre-1.0 with three-figure weekly downloads), so it was rejected rather than never considered. Overridden per run by `thread answer --ui <name>` / `--classic`.',
          ),
        autoCommit: z
          .boolean()
          .optional()
          .describe(
            'Whether `thread` commits the threads repo’s `.beads/issues.jsonl` itself after every write batch (home-base-p1uj.11). DEFAULT TRUE — the only thread knob that defaults on, because threads live in their own repo whose sole writer is this tool, so committing is finishing the write rather than a new risk. Set it false to batch the commits by hand, or when the threads workspace is not a git repo. A commit that cannot be made is a WARNING, never a lost report.',
          ),
        autoPush: z
          .boolean()
          .optional()
          .describe(
            'Whether a successful `thread` commit is followed by `git push origin HEAD` in the threads repo (home-base-p1uj.20, D22). DEFAULT TRUE, and effective only when a remote named `origin` exists — with no origin nothing is attempted and nothing is printed. It exists because a commit that only ever lives on one laptop is not a backup, and it replaces the watcher daemon the dotfiles repo uses: this tool is the threads repo’s only writer, so the push belongs where the write finishes. Never `--force` and never a retry; a push that fails (offline, auth, non-fast-forward) prints ONE warning line naming the git error and exits 0, the next write pushes the backlog, and `bun run justin-sdk thread board` says how many commits are waiting meanwhile. Set it false on a machine that should stay local, or to keep the commit without the network round-trip.',
          ),
        budget: z
          .looseObject({
            defaultUsd: z
              .number()
              .positive()
              .optional()
              .describe(
                'CHAIN BUDGET (home-base-5pvrz.3, epic home-base-5pvrz B3, built 2026-12-05). DEFAULT 200. The dollars at list price, subagents included, that a session chain (a session and the sessions that continue it by handoff; a spawned session is its own chain) may spend over its whole life before it asks for more. Its budget is this plus every grant for its root in <threads state dir>/budget/grants.jsonl. `thread budget status` shows each chain’s spent against it.',
              ),
            estimates: z
              .boolean()
              .optional()
              .describe(
                'ESTIMATES LEDGER (home-base-5pvrz.2, epic home-base-5pvrz D6, built 2026-12-03). DEFAULT TRUE. `thread estimate <goal> --usd <N> --basis <text>` appends one line to <threads state dir>/budget/estimates.jsonl, and `thread estimates` shows each goal’s first and latest estimate beside what its sessions really cost, measured from the transcripts when it runs. Observe only: nothing is refused, slowed or warned. False: `thread estimate` exits 3 and writes nothing; `thread estimates` still reads.',
              ),
            mayorDefaultUsd: z
              .number()
              .positive()
              .optional()
              .describe(
                'CHAIN BUDGET of a mayor chain (a member labelled session-role:mayor), home-base-5pvrz.3, epic B3. DEFAULT 200, the same as defaultUsd: Justin, 2026-12-05, "a budget for the mayor sessions just like all the other ones, but for the mayor it’s non-blocking".',
              ),
            mayorWeeklyUsd: z
              .number()
              .positive()
              .nullable()
              .optional()
              .describe(
                'WEEKLY CHAIN BUDGET of a mayor chain (home-base-5igc3.41). DEFAULT null: none. As weeklyUsd, for a chain with a member labelled session-role:mayor; the mayor is never paused.',
              ),
            mode: z
              .enum(['off', 'notify', 'enforce'])
              .optional()
              .describe(
                'CHAIN BUDGET mode (home-base-5pvrz.3 and .4, epic B4, B7, B10). DEFAULT "notify" (home-base-5igc3.41, 2026-12-05: Justin, after the brake paused three of his sessions, "Let’s DISABLE any blocking of sessions right now due to the budget"). "enforce" is opt-in: the heads-ups at warnPercent and 100 % (one per threshold per budget level), and the brake (`thread budget hook` on PreToolUse) on a chain that is not a mayor chain, is at or over its budget, has had no line typed by Justin for quota.attendedGraceMinutes, and got its 100 % heads-up at least 15 minutes ago: every tool call but thread budget|status|ask, PushNotification, ToolSearch, SubagentHandback and cd is denied until a grant or Justin typing. Anything the brake cannot measure allows. "notify": the heads-ups and `thread budget ask`, nothing refused. "off": no hook runs past one config read, `thread budget ask` exits 3 and writes nothing; `thread budget status`, approve, deny and grant still work.',
              ),
            warnPercent: z
              .number()
              .positive()
              .max(100)
              .optional()
              .describe(
                'CHAIN BUDGET first heads-up, in percent of the chain’s budget (home-base-5pvrz.3, epic B4). DEFAULT 75. Read by the heads-up notices (dispatch 4, home-base-5pvrz.4); `thread budget status` marks a chain at or past it.',
              ),
            weeklyUsd: z
              .number()
              .positive()
              .nullable()
              .optional()
              .describe(
                'WEEKLY CHAIN BUDGET (home-base-5igc3.41, 2026-12-05). DEFAULT null: no weekly budget. The dollars at list price, subagents included, that a session chain may spend inside the current usage week (requests dated at or after the week’s start, which is the reset that live.json or samples.jsonl names minus 7 days, the week `thread status` uses for "Cost this week"), beside its lifetime budget (defaultUsd). Its weekly budget is this plus every grant made with --weekly during this week, in <threads state dir>/budget/weekly-grants.jsonl. The heads-ups fire for it at warnPercent and 100 %, once per level per week; in mode enforce its 100 % pauses like the lifetime budget’s. A project’s null turns off a user file’s value.',
              ),
          })
          .optional()
          .describe(
            'thread.budget: the expected-against-actual ledger (home-base-5pvrz.2) and the chain budget (home-base-5pvrz.3). Each field: default ← user file ← project file.',
          ),
        capture: z
          .boolean()
          .optional()
          .describe(
            'Whether the `thread capture` hooks installed by `justin-sdk add thread-hooks` record every user prompt (UserPromptSubmit) and every final Claude message (Stop) of a session (home-base-k0b8n.9, K10). DEFAULT TRUE, and gated by `enabled` as well: BOTH must be true. Each turn appends one line to ~/.local/state/justin-threads/messages/<sessionId>.jsonl (local only — never committed, never pushed) and a detached child keeps the thread bead’s last user message / last Claude response current, creating the bead if the session has none, so threads stay up to date whether or not a status report is ever written. Subagents, `claude -p` runs (CLAUDE_CODE_ENTRYPOINT=sdk-cli) and empty messages are never captured. The hook always exits 0 and prints nothing. Set it false in a repo’s justin-sdk.config.json to opt that repo out.',
          ),
        chainNames: z
          .boolean()
          .optional()
          .describe(
            'CHAIN NAMES (home-base-l2ejg.11, built 2026-11-14). DEFAULT TRUE. Every chain of handed-off sessions gets a name no other chain has had, from a pool of names from Final Fantasy IV, VI and VII (home-base-13h2s.9; Simpsons characters before 2026-11-30, and chains named then keep their names), and its titles show the name and the handoff number in one mark: "[MAYOR][HOME][Kefka-7] <title>", "[HOME][Kefka] <title>" for a first session. The names are handed out by a machine-wide registry, `<threads state dir>/chain-names-final-fantasy.jsonl`, one line per chain, beside `chain-names.jsonl`, the file of the Simpsons pool, which older SDKs go on using; when the pool is used up the next generation is "Kefka II". The capture hook writes the name as a `chain:Kefka` label on the session bead (a link copies it to the successor), and the inbox, the dashboard and `thread status` name a chain without the label from the registry, writing no bead. A failure leaves the session unnamed and is recorded in capture.jsonl as `chainName`. Off: titles show "[#7]" as before, and no name is handed out or written.',
          ),
        changeCheck: z
          .looseObject({
            enabled: z
              .boolean()
              .optional()
              .describe(
                'EVERY QUESTION THAT ASKS HIM TO APPROVE A CHANGE SHOWS IT (home-base-5igc3.127.3, built 2026-12-22). DEFAULT TRUE: a question of any priority whose question line asks Justin to let a change through that already exists and can be read (merge or land a branch, put a rule or other text live, ship something as drafted, add lines that are written already), and that names no `--change`, no `--document` and no `--run`, is refused with exit 2 and nothing is filed. The refusal prints the same command with `--change`, and with `--no-change`, which files the question with the reason as its last context line. `--do` questions are never checked. False: such a question is filed. When this switch cannot be read, or the check fails, the question is filed and one line on stderr says the check did not run.',
              ),
          })
          .optional()
          .describe(
            'thread.changeCheck: whether `thread ask` sends back a question that asks Justin to approve a change and names none (home-base-5igc3.127.3). default ← user file ← project file; either file can turn it on or off.',
          ),
        compactQuestions: z
          .boolean()
          .optional()
          .describe(
            'SHORTER REPEAT REPORTS (home-base-1rxt0.4 D3, built 2026-11-12). DEFAULT TRUE. In `thread status`, an open P2 to P4 question that the report at the end of Claude’s previous turn showed with the same content prints as its one first line (number, priority, title, id), and one line after the questions names them and says to ask for the full report. In full every time: P0 and P1 questions, a question that is new or changed since that report, every question in a session’s first report (a successor’s too), and everything under `thread status --full`. 🆕 and 🔄 mark what is new and changed whatever this says. False: every question in full, as before. Set it false in the user file to turn it off everywhere.',
          ),
        continueOnAnswers: z
          .boolean()
          .optional()
          .describe(
            "EXPERIMENTAL, OFF (home-base-qzftf.42.1, 2026-12-07). DEFAULT FALSE: `thread continue-request` refuses and writes nothing, and the continue-on-answers mod submits nothing. On: after Justin submits answers in the Triage app, `thread continue-request` writes a request that the mod (home-base mods/continue-on-answers) turns into an automated message starting the session's next turn. ONLY THE USER CONFIG FILE CAN TURN IT ON: `true` in a project justin-sdk.config.json is ignored and named as a config problem, while `false` there still turns it off. To be turned on by default only after Justin has watched one live test (home-base-taxig.2 criterion 10).",
          ),
        dashboardUi: z
          .enum(['tui', 'web'])
          .optional()
          .describe(
            'Which dashboard `thread dashboard` opens (home-base-yukaf.11 D-WEB, built 2026-10-18). DEFAULT "tui": the full-screen terminal dashboard (`bun run threads` in home-base). "web" is the EXPERIMENT: a page on 127.0.0.1 (ephemeral port, a per-run token in the URL) listing the inbox sections as cards with Open in cmux / Archive / Done / Mark read or unread buttons. Each button names the session by id and session bead id plus the card’s version; the server re-reads the inbox and refuses (409, reason shown on the page) when the session is gone, its bead id differs or the card changed since the page showed it, and only then runs the same command the TUI key runs. Every action is logged to ~/.local/state/justin-threads/dashboard-web.jsonl. Overridden per run by `thread dashboard --web` / `--tui`.',
          ),
        defaultUsedPrompt: z
          .boolean()
          .optional()
          .describe(
            'DEFAULT-USED PROMPT (home-base-qzftf.34.2 F1, built 2026-12-02). DEFAULT FALSE. On: `thread status`’s What to mark names each open P2 or P3 question of the session (and of the sessions it continues) whose timer ran out unanswered, with the `thread default-used` command that marks it once the session goes ahead on its default; a question labelled default-waits (`thread ask --default-waits`) is never named. Off: What to mark names none, and judges no timer. `thread default-used` and `thread defaults-used` work either way.',
          ),
        doneClosesCarried: z
          .boolean()
          .optional()
          .describe(
            'DONE CLOSES CARRIED WORK (home-base-qx61b.5, built 2026-11-28). DEFAULT FALSE. On: `thread done` and `thread archive` on the newest session of a handoff chain treat the sessions before it as its own, so each carried question, and each carried request an earlier session filed, that no session outside the chain holds is closed, and each request the chain adopted is released with the earlier sessions’ `sid:` labels removed; `thread unmark` puts them back. A chain that cannot be read whole keeps the old rule and says so. Off: a bead that any earlier session also holds is left with it, as before.',
          ),
        draftsScanHook: z
          .boolean()
          .optional()
          .describe(
            'UNSENT-DRAFTS SCAN FROM THE HOOKS (home-base-fmf1n, built 2026-11-15). DEFAULT FALSE. On: the UserPromptSubmit and Stop hook `thread drafts hook` starts `thread drafts scan` at most once per wall-clock hour on this machine, from a session inside cmux, as a detached child that outlives the hook. It is a process cmux started, so cmux lets it in, where the launchd chores agent is refused. The first hook of each hour claims the hour with a file under <threads state dir>/drafts-scan/claims/; every scan, hook-started or typed, appends one record to <threads state dir>/drafts-scan/runs.jsonl. The chores board judges the hook-started records only, because a scan by hand (or by the threads dashboard) says nothing about whether the hook works, and it tolerates one failed hook-started scan: it reads failed only on the second in a row, because a single scan fails when the Mac is too busy for cmux to answer in time. The hook prints nothing and exits 0 whatever happens. Off: the hook does nothing.',
          ),
        enabled: z
          .boolean()
          .optional()
          .describe(
            'The PREFLIGHT BRANCH POINT for thread reports, not a master switch (home-base-p1uj D6; corrected 2026-09-12, F7b). DEFAULT FALSE. It decides one thing: whether `thread prepare` prints THREADS: ENABLED or THREADS: DISABLED, which is the line the wrap-up rule branches on to fall back to the plain text status report. It does NOT disable the command group — `thread report`, `board`, `answer` and `inbox` all still work when it is false, which is deliberate: a human running them by hand should not be silently refused.',
          ),
        enforce: z
          .boolean()
          .optional()
          .describe(
            'Whether the `Stop` hook installed by `justin-sdk add thread-hooks` may BLOCK a session that ends on a status report it cannot prove was recorded (home-base-p1uj.15). DEFAULT FALSE, and the only knob here that can take a turn away from Claude: with it on, `thread stop-check` sees the report delimiters in the final message, finds no archived report newer than Justin’s last message, and exits 2 with a one-line reason telling the agent to run `thread prepare` and `thread report --file`. It blocks a turn at most once (a marker keyed by session and prompt id, plus Claude Code’s own stop_hook_active), never blocks a subagent, and passes silently whenever it cannot measure — a missing transcript, an unreadable archive, a payload that is not JSON. Installing the hook and arming it are two decisions; this is the arming one.',
          ),
        enforceMinTurnMinutes: z
          .number()
          .positive()
          .optional()
          .describe(
            'With enforceMode "workTurns": a turn at least this many minutes long (from Justin’s last message to the Stop) counts as real work, like a `git commit` does (home-base-k0b8n.11, K12). DEFAULT 20.',
          ),
        enforceMode: z
          .enum(['reportShaped', 'workTurns'])
          .optional()
          .describe(
            'WHAT an armed `thread stop-check` refuses (home-base-k0b8n.11, K12 — the refusal experiment). DEFAULT "reportShaped": only a final message shaped like a status report that was not recorded, which has never fired in practice. "workTurns" ALSO refuses, once per turn, a turn that ran a `git commit` or lasted at least enforceMinTurnMinutes and yields with no report archived since Justin’s last message. Needs `enforce: true`. Every decision, pass or block, is logged to ~/.local/state/justin-threads/stop-check.jsonl; `thread stop-check --stats` summarises it.',
          ),
        fullReportCommand: z
          .boolean()
          .optional()
          .describe(
            'THE /full-report COMMAND ANSWERS ITSELF (home-base-1rxt0.14, built 2026-11-13). DEFAULT FALSE. The thread-rules component installs `.claude/commands/full-report.md`, so `/full-report` is a known command. On: the UserPromptSubmit hook `thread full-report` blocks a prompt of exactly `/full-report` and shows Justin the output of `thread status --full` as the reason, so no model turn happens. A report longer than Claude Code’s 10,000-character hook cap is cut at a line and ends with one line saying how to print the rest. Any failure lets the prompt through, says so in a hook message, and Claude then runs the command as the command file tells it. Off: the prompt goes to Claude, which runs `thread status --full` and pastes it. Install writes a per-handler entry only where this is on; in dispatch mode the dispatcher starts the hook only for that exact prompt.',
          ),
        handoff: z
          .looseObject({
            autoPickup: z
              .boolean()
              .optional()
              .describe(
                'home-base-npbse.1.2. DEFAULT FALSE: a successor picks up its handoff only when its model runs `thread request --continues`. True: `thread handoff` types JUSTIN_SDK_CONTINUES=<predecessor bead> before `claude`, the capture hook links the session and carries every open request and question over at every prompt and turn end until that holds, the kickoff tells the successor to check rather than run the command, the [thread] line and `thread status` say "handoff pickup not done" until it holds, and the inbox says "handed off, not picked up" 10 minutes after a handoff that nobody picked up.',
              ),
            compact: z
              .boolean()
              .optional()
              .describe(
                "HANDOFF BY COMPACTION (home-base-13h2s.7, built 2026-11-30; every session since home-base-5igc3.68.1, 2026-12-13, mayor sessions only before). DEFAULT FALSE: nothing changes. True, in every top-level session whose bead can be read: `thread handoff` (no --to) hands off by compaction in the same tab instead of opening a new one, whatever `successor` says: it notes the session bead, prints and saves the handoff block, and writes a compaction request that the compact-handoff mod (home-base mods/compact-handoff) acts on when the turn ends; when the mod has not recorded that it loaded in the session, a mayor session files a P0 question asking Justin to type /compact, and any other session hands off in a new tab instead (home-base-5igc3.68.5 D9). A session that is not a mayor first passes the handoff gate's chain-level checks (the kill switch, usage, the pacing hold, the unattended count including its own compactions since Justin last typed, the spend quota), and a refusal stops the compaction; a mayor's runs no gate (home-base-5igc3.68.5 D8). Install writes a PreCompact hook (`thread compact-guidance --hook`) that gives Claude Code the guidance (templates/compaction/guidance.md) and the saved note as the summary instructions, for every compaction of such a session; after a compaction, session-start tells the session it continued by compaction and to run `thread compact --done`. Bare `thread compact` refuses and points at `thread handoff`. A subagent, or a session whose bead cannot be read, behaves as off. Nothing but the mod starts a compaction. ITERATION (home-base-ej8ag.5, 2026-12-03): with this true, every compaction of ANY session counts as the next iteration: its bead's `handoff-number:` goes up by one (labels `compactions:<n>`), so the tab, the workspace and the Claude Code session name show [Cecil III-26] after [Cecil III-25]. A compaction counts only when the session's own main transcript shows it, so a subagent's compaction never raises the number (home-base-ej8ag.5.2). False is the off switch: `thread handoff` opens a tab as before, and nothing is counted or renamed.",
              ),
            maxLiveSessions: z
              .number()
              .int()
              .positive()
              .optional()
              .describe(
                'The handoff gate refuses while more Claude Code sessions than this are live on this machine (D2). Counted from ps, the cmux hook store, each pane’s status-line session id and `claude agents --json`; a count that cannot be read refuses too. The default comes from a count on Justin’s machine (home-base-mbnjv.1 notes).',
              ),
            maxUnattendedHandoffs: z
              .number()
              .int()
              .nonnegative()
              .optional()
              .describe(
                'The handoff gate refuses once this many handoffs have happened in a row since Justin last typed in the chain (D2). Counted by walking the session beads’ `continues:` labels back; a session counts as attended when its message log holds a prompt after its first one (the first is a successor’s kickoff), and the first session of a chain counts as attended. A chain that cannot be read refuses.',
              ),
            permissionMode: z
              .enum(HANDOFF_PERMISSION_MODES)
              .optional()
              .describe(
                'The `claude --permission-mode` the successor session starts in (D7).',
              ),
            pickupMessages: z
              .boolean()
              .optional()
              .describe(
                "home-base-z7o2m D7. DEFAULT FALSE: the handoff block is unchanged. True: `thread handoff` adds a section to the block with every message Justin typed in the session handing off (his words only, never Claude's replies; successor openings and machine-sent lines left out), each with its id for `thread messages --context <id>`, the newest kept when the section passes 40,000 characters.",
              ),
            predecessor: z
              .enum(HANDOFF_PREDECESSOR_MODES)
              .optional()
              .describe(
                'What becomes of the handed-off session’s tab once its successor has linked itself (D6): "keep" leaves it running, "exit" ends Claude Code there and leaves a tombstone naming the successor, "close" closes the tab. exit and close act only after the handshake, which reads the tab’s screen and needs the status line to show the session id as "⌗ <session id>": without it they never act, and the tab is kept after 20 minutes ("handshake failed: screen"). They also end any subagent or background shell still running in that tab.',
              ),
            readMessages: z
              .boolean()
              .optional()
              .describe(
                "home-base-n1qy7.16 E1 to E4. DEFAULT TRUE: the handoff block of every session, mayor, conductor or any other, gets one more line in its \"To pick it up\" list, telling the successor to run `thread messages --chain <the handing-off session's bead> --sessions 3 --annotate` first and read all of its output: Justin's own words from his last 3 sessions, each followed by what Claude did after it. The line comes after the mayor-skill line where there is one, otherwise right after the `thread request --continues` line. False is the off switch: no reading line in any block. Set it in a repo's justin-sdk.config.json for that repo, or in the user config for every repo that does not set it itself.",
              ),
            successor: z
              .boolean()
              .optional()
              .describe(
                'THE FEATURE KNOB (epic home-base-mbnjv D10). DEFAULT FALSE: `thread handoff` labels the session, writes its note and prints the handoff block, exactly as before the epic, and starts nothing. True: it also passes the handoff gate and starts the successor in a new tab of the same cmux workspace. A file `<threads state dir>/handoff-off` (default ~/.local/state/justin-threads/handoff-off) refuses every handoff on the machine whatever this says; its text is shown as the reason.',
              ),
            usage: z
              .looseObject({
                check: z
                  .boolean()
                  .optional()
                  .describe(
                    'False skips the handoff gate’s usage check entirely: no sample is read and no usage ceiling applies. An off switch for when the hourly /usage sampler cannot read the panel, so that every handoff would otherwise refuse with usageUnknown; delete it once the sampler records an ok sample again. Default true.',
                  ),
                maxSampleAgeMinutes: z
                  .number()
                  .positive()
                  .optional()
                  .describe(
                    'The newest /usage sample (the hourly claude-usage history) must be at most this many minutes old; an older one, a missing history or a failed newest sample makes the reading unknown, and `onUnknown` says what happens then.',
                  ),
                maxSessionPercent: z
                  .number()
                  .min(0)
                  .max(100)
                  .optional()
                  .describe(
                    'The handoff gate refuses when the newest sample’s 5-hour session window is above this percentage. It applies only when that sample shows a 5-hour window; a sample whose panel printed no `Current session` line is judged on its week windows alone.',
                  ),
                maxWeekPercent: z
                  .number()
                  .min(0)
                  .max(100)
                  .optional()
                  .describe(
                    'The handoff gate refuses when the newest sample’s all-models week window is above this percentage.',
                  ),
                onUnknown: z
                  .enum(['allow', 'refuse'])
                  .optional()
                  .describe(
                    'What a handoff does when the usage reading is unknown (no history, a failed newest sample, or one older than maxSampleAgeMinutes). `allow` (default since 2026-11-12, home-base-2gi9h.7) hands off anyway, prints a ⚠️ Usage line and notes it on the session bead; it still refuses when the newest good sample’s week window was over maxWeekPercent and has not reset since. `refuse` refuses with usageUnknown, as before. `thread spawn` follows this setting too (since 2026-11-19, home-base-kj353): with `allow` it starts the session, prints a ⚠️ Usage line and notes it on the calling session’s bead.',
                  ),
                paceHold: z
                  .boolean()
                  .optional()
                  .describe(
                    `THE PACING HOLD (home-base-jm5kg.17). DEFAULT FALSE: \`claude-usage pace\` and the warnings report the pace, and the gate ignores it. True: wherever the handoff gate runs (so \`thread handoff\`, and \`thread spawn\` where \`successor\` is on), the gate also refuses when the week is more than ${PACING_DEFAULTS.holdPointsAhead} points ahead of an even pace, or when the pace cannot be worked out. Even pace is the share of the week elapsed since the reset. It adds a refusal and replaces nothing: \`maxWeekPercent\` applies either way. It refuses only new unattended work, never a running session. \`check: false\` skips it too, because no sample is read.`,
                  ),
              })
              .optional()
              .describe(
                'thread.handoff: the usage ceilings, read from the hourly claude-usage samples, never a live /usage read.',
              ),
          })
          .optional()
          .describe(
            'thread.handoff: whether `thread handoff` starts a successor session, and the limits its gate enforces (epic home-base-mbnjv C1). Each field resolves on its own, default ← user file ← project file.',
          ),
        nameWorkspaces: z
          .boolean()
          .optional()
          .describe(
            'CMUX WORKSPACE NAMES (home-base-j8q3e.5, built 2026-10-16). DEFAULT FALSE: off until Justin has read `thread workspace-name --all --dry-run` and turns it on. When true, a session whose bead has a real title (no `auto-title` label) names the cmux workspace holding its surface "[REPO] <session title>", on each prompt and Stop (the capture child) and after `thread request` / `thread title`. A name Justin set himself is kept after it in parentheses; every name the tool sets is first written to ~/.local/state/justin-threads/workspace-names.jsonl, and `thread workspace-name --restore` puts the old names back. Needs `sessionBeads`.',
          ),
        nudge: z
          .boolean()
          .optional()
          .describe(
            'STATUS REPORT V4 (home-base-vzwbj.4 D3, built 2026-10-11 by home-base-vzwbj.4.4). DEFAULT TRUE, but inert unless `sessionBeads` is on too. The PostToolUse hook `thread nudge` (matcher Bash, installed by thread-hooks) prints ONE line into Claude’s context — at most once per turn, never blocking — when a Bash command ran `git commit` and the session has no request in progress: "[thread] you committed but no request is in progress for this session — …". Set false to silence it.',
          ),
        openSince: z
          .string()
          .optional()
          .describe(
            'THREAD OPEN WINDOW (home-base-yukaf.22, built 2026-10-19). DEFAULT "7d". How far back `thread open` looks for unfinished sessions when neither --since nor --days is given: a whole number and h (hours), d (days) or w (weeks), like "24h", "3d", "2w". A value in any other shape is named as a config problem and ignored (the default applies). --since <duration> or --days <n> override it per run.',
          ),
        permissionCheck: z
          .looseObject({
            enabled: z
              .boolean()
              .optional()
              .describe(
                'NO QUESTION FOR WHAT NEEDS NO PERMISSION (home-base-8etk4.1, built 2026-12-21). DEFAULT FALSE: `thread ask` files every valid question, as before. True: a P0 whose question line only asks Justin for permission to merge, push, publish or leave a worktree is refused with exit 2 and nothing is filed; the refusal says what to do instead and prints the same command with `--anyway`, which files the question with the reason and the label asked-anyway. P1 to P4 questions and `--do` are never checked. When this switch cannot be read, or the check fails, the question is filed and one line on stderr says the check did not run.',
              ),
          })
          .optional()
          .describe(
            'thread.permissionCheck: whether `thread ask` sends back a blocking question that only asks for a permission no session needs (home-base-8etk4.1). default ← user file ← project file; either file can turn it on or off.',
          ),
        pinnedProjects: z
          .array(z.string())
          .optional()
          .describe(
            'PINNED PROJECTS (home-base-yukaf.9 D-PINS, built 2026-10-18). DEFAULT []. Repo folder names (as `thread inbox` shows them, e.g. "home-base") that `thread inbox --by-repo` and the threads TUI’s "by repo" grouping (g) list first, in this order; the other repos follow, newest session first. Matched ignoring case; a pinned repo with no session in view adds nothing. A later config layer replaces the list. Only reorders: nothing is hidden or added.',
          ),
        popupCheck: z
          .looseObject({
            mode: z
              .enum(['off', 'permission', 'inbox'])
              .optional()
              .describe(
                'QUESTIONS ASKED AS A POP-UP (home-base-8etk4.4, built 2026-12-21). DEFAULT "off": every pop-up opens, as before. "permission": a pop-up (Claude Code’s AskUserQuestion tool) in which every question only asks Justin for permission to merge, push, publish or leave a worktree is sent back with the words `thread ask` uses. "inbox": as "permission", and every other pop-up is sent back with the `thread ask` command that files the same question, so that it reaches his inbox. Always opens: in plan mode, for a subagent, and in a repo without session beads; in "inbox", one that asks more than such a permission also opens when he typed in the session in the last 10 minutes. When the check cannot run, the pop-up opens and one line says so.',
              ),
          })
          .optional()
          .describe(
            'thread.popupCheck: what the PreToolUse hook `thread popup-check` does with a question a session asks as a pop-up in its own tab (home-base-8etk4.4). default ← user file ← project file; either file can set it.',
          ),
        privateInInbox: z
          .boolean()
          .optional()
          .describe(
            'PRIVATE SESSIONS IN THE INBOX (home-base-5igc3.97 D10(b), built 2026-12-18). DEFAULT false. Read from the USER file only; a project file’s value changes nothing. False: `thread inbox` (and Triage, which reads it), the threads dashboard and the mayor’s views leave out every session that `sessionPrivacy` calls private (in a repo `privateRepos` lists, marked with `thread private`, or whose privacy cannot be told, such as when the user file cannot be read), and say in one line how many were hidden and why. True shows them like any other session. Other commands that read the inbox to act (open, close, continue) are unchanged.',
          ),
        privateRepos: z
          .array(z.string())
          .optional()
          .describe(
            'PRIVATE REPOS (home-base-bj5xm, 2026-11-13). Read from the USER file only; a project file’s value is ignored. Paths (~ allowed) of repos whose sessions must never reach the threads repo (~/Dev/threads), which is pushed to GitHub. A session whose working directory is inside one of them (worktrees included, matched by path prefix) gets no thread bead and no thread-bead updates from any writer: the capture hook, the hourly backfill, `thread report`, `thread start`, `thread done`, `thread answer`. Its messages stay in the local message log, which is never pushed. `thread private` marks one session the same way. Fails closed: a user file that cannot be read or parsed, or an entry that is not an absolute or ~ path, makes EVERY session private until it is fixed. DEFAULT none.',
          ),
        quota: z
          .looseObject({
            attendedGraceMinutes: z
              .number()
              .nonnegative()
              .optional()
              .describe(
                'A group whose latest line Justin typed is younger than this many minutes is attended: the week floor does not brake its running sessions, because his own prompt just started the work (D4). Handoff and spawn ignore it: the floor applies to them always.',
              ),
            chainWeekPercent: z
              .number()
              .min(0)
              .max(100)
              .optional()
              .describe(
                'A group (sessions linked by handoff and spawn labels) may spend at most this percent of the week since the latest line Justin typed in any of its sessions (D2).',
              ),
            dollarsPerWeekPercent: z
              .looseObject({
                fable: z
                  .number()
                  .positive()
                  .optional()
                  .describe('Fable (and Mythos) dollars per 1 % of the week.'),
                opus: z
                  .number()
                  .positive()
                  .optional()
                  .describe('Opus dollars per 1 % of the week.'),
                other: z
                  .number()
                  .positive()
                  .optional()
                  .describe(
                    'Dollars per 1 % of the week for haiku and every other priced family.',
                  ),
                sonnet: z
                  .number()
                  .positive()
                  .optional()
                  .describe('Sonnet dollars per 1 % of the week.'),
              })
              .optional()
              .describe(
                'List-price dollars (the session-cost estimate) per 1 % of the week, per model family (D1). Fitted by `claude-usage calibrate` on 2026-10-30 (home-base-ys9t7.5.1). `other` covers haiku and any other priced family; its default is the most expensive per percent, so an unfitted family is never undercounted.',
              ),
            floorWeekPercent: z
              .number()
              .min(0)
              .max(100)
              .optional()
              .describe(
                'At or above this percent of the week (the newer of the statusline store live.json and the hourly samples, all-models or any per-model week), unattended work is over (D4).',
              ),
            mode: z
              .enum(QUOTA_MODES)
              .optional()
              .describe(
                'THE FEATURE KNOB (request home-base-ys9t7.5, D5). DEFAULT "off": nothing is computed or enforced. "observe": every verdict is computed and what it would have refused is logged, and everything is allowed. "enforce": the handoff and spawn gates refuse and the brake denies.',
              ),
            projectDayWeekPercent: z
              .number()
              .min(0)
              .max(100)
              .optional()
              .describe(
                'A project (a repo and its worktrees) may spend at most this percent of the week in a rolling 24 hours, counting only requests after the latest line Justin typed in any of its sessions (D3).',
              ),
            recheckSeconds: z
              .number()
              .positive()
              .optional()
              .describe(
                'A running session recomputes its cached quota verdict at most this often (D6).',
              ),
          })
          .optional()
          .describe(
            'thread.quota: the spend quota that stops a handoff chain or a project from using up the week while Justin is away (request home-base-ys9t7.5). Every limit is in percent of the week. Each field resolves on its own, default ← user file ← project file.',
          ),
        records: z
          .boolean()
          .optional()
          .describe(
            'LIGHT RECORDS RULE (home-base-qx61b.2 R4, built 2026-11-28). DEFAULT FALSE. On: the thread-rules component installs `.claude/rules/justin-sdk/records.md`, which tells sessions to file each answer they give Justin with `thread reply "<his question>" --answer "<the answer>"` and each thing he should know with `thread fyi "<one line>"`, as well as writing them in the message. Each is one bead (type docs, label `fyi` or `reply` plus `sid:`, no parent), open until Justin archives it, for the triage app. Off: the rule is not installed, and doctor warns about a records.md that is present. The two commands work either way wherever `sessionBeads` is on; only the rule that teaches them is gated.',
          ),
        render: z
          .looseObject({
            emojiHeader: z
              .boolean()
              .optional()
              .describe(
                'Whether the report header shows repo / branch / worktree / tokens as emoji-prefixed values with no field titles (home-base-p1uj D19). DEFAULT TRUE. False restores the titled fields (**Repo:** … **Branch:** …), which are longer but self-describing. Tokens render as "497k", or "497k / 470k" when usage-check has a numeric wrapUpAt for this session\u2019s role.',
              ),
          })
          .optional()
          .describe('thread: how the rendered report looks.'),
        repoDir: z
          .string()
          .optional()
          .describe(
            'The bd workspace holding `thread` and `ask` beads (home-base-p1uj.11). DEFAULT ~/Dev/threads. Overridden by the JUSTIN_THREADS_REPO_DIR env var, which outranks both config files.',
          ),
        reportByMod: z
          .boolean()
          .optional()
          .describe(
            'STATUS REPORT BY MOD (home-base-eoesm, built 2026-12-04). DEFAULT FALSE. Takes effect only in a session where the status-report mod wrote its marker <threads state dir>/mod-reports/<session id>/loaded.json, and only while the mod is shown running: it rewrites the marker at the end of every turn, and a marker older than the end of the previous turn, or a pending.json from that turn left untaken, puts the session back on the paste path with one loud line above Part 1. Without the marker nothing changes. On, with the mod running: plain `thread status` prints `REPORT BY MOD: ON` under `SESSION BEADS: ENABLED` and, in place of Part 1, the steps for this mode (your final message is your own part; do not paste the block; do not send the report file), then What to mark and the verdict. At the end of a work turn the mod runs `thread mod-report`, which writes the full report to <threads state dir>/mod-reports/<session id>/report-<time>.md and names it in latest.json, and the mod shows it to Justin and sends him the file. `--full`, `--changes`, `--message` and `--report-file` work as before. The Stop hook never sends such a session back for a missing block. Off: everything as before.',
          ),
        requestMessage: z
          .boolean()
          .optional()
          .describe(
            'REQUEST CARRIES JUSTIN’S MESSAGE (home-base-6ujwi D9 to D14, built 2026-11-18). DEFAULT FALSE. When true, `thread request "<title>"` (with or without `--overarching`) and `thread request --bead <id>` append a section to the request bead’s description holding Justin’s newest message in this session, verbatim, with its id (`thread messages --context <id>` resolves it) and its local time. Existing description text is never changed, and a section for the same message is written once. A session with no message of his gets one line saying how it began; a private session gets nothing; when the message log lags the transcript nothing is attached and the section says the message could not be established. The command prints one line saying what was attached or why not, and a failed attach never changes its exit code. Requests carried over by `--continues` get nothing. Off: the message log is not read and the output is as before.',
          ),
        runApproved: z
          .looseObject({
            enabled: z
              .boolean()
              .optional()
              .describe(
                "EXPERIMENTAL, OFF (home-base-vy95a.17.1, 2026-11-28). DEFAULT FALSE: `thread run-approved` refuses with exit 3 and runs nothing, and `thread ask --run` is refused with exit 2. ONLY THE USER CONFIG FILE CAN TURN IT ON: `true` in a project justin-sdk.config.json is ignored and named as a config problem, while `false` there still turns it off (home-base-vy95a.17.3 F4). No allow rule exists for it, and it is not an approval path: do not use it to act on Justin's answers. Known gaps are listed in home-base-vy95a.17.3, which gates any further use.",
              ),
          })
          .optional()
          .describe(
            'thread.runApproved: whether `thread run-approved` may run in this repo at all (home-base-vy95a.17.1). default ← user file ← project file.',
          ),
        sessionBeads: z
          .boolean()
          .optional()
          .describe(
            'STATUS REPORT V4 (home-base-vzwbj.4 D6, built 2026-10-11 by home-base-vzwbj.4.1). DEFAULT FALSE. With it on, the `thread capture` hook ALSO files a `session` bead (in_progress, labels session / sid:<id> / auto-title, plus cmux-surface: / cmux-workspace: when known) in the repo’s OWN beads workspace on a session’s first captured prompt, records which DB holds it in ~/.local/state/justin-threads/sessions.jsonl, and injects one `[thread] session …` line into Claude’s context on every prompt (mirrored to you). `thread request` and `thread title` need it. A repo with no br workspace gets no bead and no line. Off: none of that happens anywhere, and the ~/Dev/threads thread bead is written exactly as before either way. Rides on capture, so `enabled` and `capture` must be on too.',
          ),
        sessionLine: z
          .enum(THREAD_SESSION_LINE_FORMS)
          .optional()
          .describe(
            'SHORTER [thread] LINE (home-base-jj6lf.6, built 2026-12-10). DEFAULT "full": the `[thread] session …` line that `sessionBeads` sends Claude on every prompt is exactly as before (session bead id, title, request counts, the two commands, the rules path). "short": the line drops the session bead id, the title and the rules path, and keeps the request counts, both commands in full, and every extra part (new answers from Justin and their bullets, the handoff and pickup warnings, an unreadable-count note): `[thread] session requests: 3 open, 1 done · new work → bun run justin-sdk thread request "…" · before you yield: bun run justin-sdk thread status`. It still starts with `[thread] session`, so context-audit counts it as the same line. Any other value is named as a config problem, like a misspelled dashboardUi.',
          ),
        spawn: z
          .looseObject({
            allowed: z
              .boolean()
              .optional()
              .describe(
                'WHO MAY START SESSIONS (home-base-11ya7.9, 2026-11-03). DEFAULT FALSE: `thread spawn` refuses with exit 2 and opens nothing, `--dry-run` included, and tells the caller to file the work as a bead and tell Justin. True: `thread spawn` runs as before (the handoff gate and the spend quota still apply). Read from the repo the command runs in (its cwd). Justin wants only the home-base mayor to start sessions in other projects, so only home-base’s project file turns it on.',
              ),
            holdersGate: z
              .boolean()
              .optional()
              .describe(
                'ALREADY-HELD CHECK (home-base-5uu56.2.4, 2026-11-08). DEFAULT FALSE: `thread spawn` does not look at the kickoff’s beads. True: before anything opens, `thread spawn` finds the target repo’s bead ids in the kickoff text and refuses with exit 3 when an unfinished session other than this one already holds one (`thread holders <bead>` shows what it found); `--anyway` starts it regardless. A bead that could not be checked refuses too.',
              ),
          })
          .optional()
          .describe(
            'thread.spawn: whether `thread spawn` may run in this repo at all (home-base-11ya7.9). Each field resolves on its own, default ← user file ← project file.',
          ),
        stages: z
          .array(z.string())
          .optional()
          .describe(
            'STATUS REPORT V4 (home-base-vzwbj.4 D1, built 2026-10-11 by home-base-vzwbj.4.3): the ladder a request climbs, in order. `thread stage <request> <name>…` labels the request `stage:<name>` and refuses any name not in this list (printing the list); Part 1 of `thread status` / `thread show` shows the highest stage reached and the next one. Names are plain tokens (letters, digits, . _ -), distinct, at least one; a list that breaks that is named as a config problem and the default is used.',
          ),
        startOnSessionStart: z
          .boolean()
          .optional()
          .describe(
            'DEPRECATED (2026-10-05, home-base-39co9 D2): it has NO EFFECT. It used to let a SessionStart hook create the session’s thread bead before anything happened in it; the bead is now created by `thread capture` on the session’s first prompt, and `thread start --hook` does nothing. Still accepted so configs that carry it keep parsing; delete it from your config when convenient.',
          ),
        tabRecord: z
          .boolean()
          .optional()
          .describe(
            'TAB RECORD (home-base-kwand.1, built 2026-11-17). DEFAULT TRUE. `thread tabs record` (the hourly `thread-tab-record` chores job in home-base) reads cmux’s own saved session files under ~/Library/Application Support/cmux/ (never the cmux socket) and appends the open windows, workspaces and tabs, each tab with its Claude session id, to <threads state dir>/tab-records/ (local only, never committed or pushed). `thread tabs before-restart` reads those records to list what was open before the last boot or cmux launch. False: `thread tabs record` says it is off, writes nothing and exits 0; `before-restart` still reads what was recorded.',
          ),
        titleSummary: z
          .boolean()
          .optional()
          .describe(
            'SESSION TITLE AS A SUMMARY (home-base-ys9t7.9.1, built 2026-10-30). DEFAULT FALSE. When true, every time a session’s title is set (`thread title`, the first request’s auto-title, or a successor inheriting its predecessor’s title) the session bead gets a `title-set:<time>` label, and `thread status` lists a "What to mark" item asking for a short summary of everything the session, and the sessions it continues, asked for and talked about, whenever requests were filed after the title was last set. The title is what the inbox shows and what `nameWorkspaces` names the cmux workspace after. Off: the old auto-title item only, and no label.',
          ),
        tracker: z
          .string()
          .optional()
          .describe(
            'TRACKER (home-base-5igc3.97 D3, built 2026-12-18). DEFAULT "br". Which tracker holds this repo’s beads: "br" (beads_rust) or "bd" (bd 1.1.0, embedded Dolt). Read only where `.beads/` holds no *.db file: with "bd" and a bd workspace there (metadata.json backend or database "dolt", and a `.beads/embeddeddolt` directory), every session-bead read and write goes to that bd store, through the repo’s own `node_modules/@beads/bd`. "bd" anywhere else is a failure naming both facts; a bd workspace without "bd" has no session beads, as before; a bd workspace that also holds a *.db file is a failure whatever this says. A br repo never reads it. Any other value is named as a config problem. Set it in the repo’s justin-sdk.config.json; removing it is the off switch.',
          ),
        triageLinks: z
          .boolean()
          .optional()
          .describe(
            'LINKS INTO THE TRIAGE APP (home-base-5igc3.124, built 2026-12-21). DEFAULT TRUE. `thread status` with --message, --report-file, --changes or --full, the status-report mod’s report, `thread show` and the handoff block print under each open question a link that opens it in the Triage app ("**Triage:** [Open Q107 in Triage](…)"), or why it has none, and one link that opens all of them. home-base’s `triage links` makes the links from one load of the inbox, which adds a few seconds to such a report; a report with no open question, and plain `thread status`, load nothing. On a machine without home-base or the Triage app nothing is printed. A lookup that fails is one line, never a failed report. JUSTIN_SDK_TRIAGE_LINKS=off switches it off for one command. False: no link and no lookup. Set it false in the user file to turn it off everywhere.',
          ),
        trimGuard: z
          .boolean()
          .optional()
          .describe(
            'TRIM GUARD (home-base-7761p.23, built 2026-11-06). DEFAULT FALSE. Independent of `enforce`. On: `thread status` saves the block it printed, whatever pipe it runs through, to <threads state dir>/status-blocks/<session id>.jsonl (newest 20), and the Stop hook (`thread stop-check`) compares the block in the final reply with the saved ones. A block that matches none of them sends the session back once, with what differs. A reply with no block passes, a whole earlier block passes, and anything it cannot read passes. `thread stop-check --stats` counts what it caught. Off: nothing is saved and nothing new is read at Stop.',
          ),
        tryCheck: z
          .looseObject({
            enabled: z
              .boolean()
              .optional()
              .describe(
                'TRYING FINISHED WORK NEVER BLOCKS (home-base-5igc3.139.1, built 2026-12-22). DEFAULT FALSE: `thread ask` files every valid question, as before. True: a P0 whose question line only asks Justin to try, test or judge finished work ("Try the new …", "Open the build: does it open?", "Does the new … work?") is refused with exit 2 and nothing is filed; the refusal says to ship it and to put what to try in the report, and prints the same command with `--anyway`, which files the question with the reason and the label asked-anyway. Never sent back: P1 to P4 questions, a choice, a sign-in, a permission, anything that creates, deletes, moves or pays, and a question that says later work needs the result. Off switch: false, or absent, in the user or the repo config. When this switch cannot be read, or the check fails, the question is filed and one line on stderr says the check did not run.',
              ),
          })
          .optional()
          .describe(
            'thread.tryCheck: whether `thread ask` sends back a blocking question that only asks Justin to try finished work (home-base-5igc3.139.1). default ← user file ← project file; either file can turn it on or off.',
          ),
        workspaceDescription: z
          .boolean()
          .optional()
          .describe(
            'WORKSPACE DESCRIPTION LISTS THE REQUESTS (home-base-jm5kg.18, built 2026-11-06). DEFAULT FALSE. With `nameWorkspaces` on, the capture hook writes the cmux workspace description: one line per request of the chain that names the workspace, other than its overarching request, done before open and oldest first within each, "✅" or "🔳" and the request’s short label (`thread request --short`), else its title cut with "…". Then, for each other Claude session in the workspace outside that chain, a line "💬💬💬 [Session] <its short title>" and its own items. Written only when the text changed. A failed read or write is recorded in capture.jsonl as `workspaceDescription` and leaves the description as it was; a description the tool did not write is left alone. The workspace name becomes "[TAG] <overarching request’s short label, else the session title>", and `thread status` asks for a short label on any open request with none. Off: no description is written, and the name is "[TAG] <session title>". Either way, a mayor session shows "[MAYOR]" before the tag and a handed-off session shows "[#<n>]" after it, with no space between the brackets: "[MAYOR][HOME][#7] <title>" (home-base-6n7my.2, home-base-1rxt0.2).',
          ),
      })
      .optional()
      .describe(
        'thread: status reports as beads. Set in the user file to turn it on everywhere; override per repo in the project file.',
      ),
    // NO 'critical-rules' SECTION, deliberately (epic home-base-dchjw D2). It
    // held `modules`, a per-repo include-list frozen at enrolment, and it is
    // retired: which rules a repo carries is decided by the prompts registry and
    // the project-type predicates at every refresh, so there is nothing per-repo
    // left to configure. `componentConfig` is a loose object, so a config that
    // still carries the block still parses — and the SDK prints one warning
    // naming the key and ignores it (see rules-enrollment.ts).
    'time-check': z
      .looseObject({
        enabled: z.boolean().optional(),
        gapHours: z
          .number()
          .nullable()
          .optional()
          .describe(
            'Hours between messages that trigger a time stamp. null disables.',
          ),
        notifyOnNewDayBoundaryHour: z
          .number()
          .nullable()
          .optional()
          .describe(
            'Hour (0-23) at which a new working day starts. null disables the once-a-day stamp.',
          ),
      })
      .optional()
      .describe('time-check: the elapsed-time notice.'),
    // home-base-5igc3.100 D9: the first-prompt line about tool installs. Read
    // by hand (tool-install/session-notice.ts toolInstallsSessionNoticeOn),
    // never through this schema: the first-prompt hook must not load zod.
    'tool-installs': z
      .looseObject({
        sessionNotice: z
          .boolean()
          .optional()
          .describe(
            "Whether the first-prompt repo-state block (`repo-state --hook`, and session-start when that hook cannot be armed) ends with one line per tool install this repo's `.mcp.json` runs (a string naming `<data>/<name>/current`, where `<data>` is `$XDG_DATA_HOME` or `~/.local/share`) that is behind its remote, at any age, or could not be checked, read from the records `justin-sdk tool fetch` writes (home-base-5igc3.100 D9). It reads files only: no git, no network. A named path that holds no install gets a line too; an install that is up to date gets none. Absent or true (DEFAULT): on. false in the USER file (`~/.config/justin-sdk/config.json`) turns it off in every repo; false in a repo's justin-sdk.config.json turns it off in that repo. Read at every first prompt, so a change applies to the next session.",
          ),
      })
      .optional()
      .describe(
        'tool-installs: the first-prompt line about tool installs this repo runs.',
      ),
    // home-base-5igc3.115 D3, D4: the tool summaries at session start. Read by
    // hand (tool-summaries.ts readToolList), so a wrong key elsewhere in the
    // file does not take them away.
    'tool-summaries': z
      .looseObject({
        enabled: z
          .boolean()
          .optional()
          .describe(
            "Whether session-start puts the summaries of this repo's listed tools into Claude's context (home-base-5igc3.115). Absent or true (DEFAULT): on wherever a repo lists tools. false in the USER file (`~/.config/justin-sdk/config.json`) turns it off in every repo, whatever the repo's own file says; false in a repo's justin-sdk.config.json turns it off in that repo. Read at every session start, so a change applies to the next one.",
          ),
        tools: z
          .array(
            z.looseObject({command: z.array(z.string()), name: z.string()}),
          )
          .optional()
          .describe(
            'The tools whose summaries a new session gets, in this order (home-base-5igc3.115). Each entry is {"name": "repo-status", "command": ["bun", "run", "justin-sdk", "repo-status"]}: session-start runs the command with `--help=summary` added, at the project root, and passes on what it prints, so the tool must answer that flag with plain text of at most 600 characters, within 5 seconds, and do nothing else. A tool that fails is named with the reason, never left out. Not on a resumed session, which already holds the text. Absent or [] (DEFAULT): no summaries. Project file only.',
          ),
      })
      .optional()
      .describe(
        'tool-summaries: what a new session is told about the tools this repo has.',
      ),
    'usage-check': z
      .looseObject({
        enabled: z
          .boolean()
          .optional()
          .describe(
            'Read from the project file only. false switches the hook off in this repo. In the user file this key is not read: the user file supplies knob values to every repo whose own file has a usage-check block, and never switches the hook on or off.',
          ),
        fyiToModel: z
          .boolean()
          .optional()
          .describe(
            'FYI NOTICES TO JUSTIN ONLY (home-base-jj6lf.6, built 2026-12-10). DEFAULT TRUE: every notice goes into the model’s context and is mirrored to you, as before. False: a top-level session’s FYI notice (the one sent every 100,000 tokens) goes to you only, as a system message, and the model never sees it. The wind-down notice, the catch-up wind-down for a session already past wrapUpAt, and every subagent’s notice still go to the model. Read from the project file, then the user file.',
          ),
        reArmDropFraction: z
          .number()
          .optional()
          .describe(
            'How far below the token count of the last notice the context must fall (as a fraction) to re-arm the ladder, e.g. after compaction.',
          ),
        roles: z
          .looseObject({
            player: z
              .looseObject({
                reArmDropFraction: z.number().optional(),
                setpoints: z.array(z.number()).nullable().optional(),
                wrapUpAt: z.number().nullable().optional(),
              })
              .nullable()
              .optional()
              .describe(
                'Overrides for a dispatched subagent, whose budget differs from its conductor’s. An absent field inherits the top-level value, and so does a null wrapUpAt; a wrapUpAt of 0 turns the directive off for subagents. A subagent’s wrapUpAt is the first number in: project roles.player, user roles.player, project top level, user top level. None means off.',
              ),
          })
          .nullable()
          .optional()
          .describe('Per-role overrides of the knobs above.'),
        setpoints: z
          .array(z.number())
          .nullable()
          .optional()
          .describe(
            'Ascending token thresholds; each announces once. null disables the ladder; absent takes the generated default.',
          ),
        shortNotices: z
          .boolean()
          .optional()
          .describe(
            'SHORT NOTICE TEXTS (home-base-5igc3.93, built 2026-12-16). DEFAULT FALSE: every notice reads as before. True: every notice, FYI and wind-down, to a session or a subagent, uses the short text, about half as long, e.g. "[Automated Usage Check] Context: 400k tokens. Not a limit: do not wind down or hand off before the wind-down notice at 500k. (notice-at=400000)". Read from the project file, then the user file.',
          ),
        wrapUpAt: z
          .number()
          .nullable()
          .optional()
          .describe(
            'Context size at or above which the notice becomes the wind-down notice (finish the work in progress, then hand off; the threshold is not a limit). Read from the project file and the user file. The repo’s number wins. A repo’s 0 turns the directive off there. A repo’s null, or no key, uses the user file’s number. No number anywhere means off (the default). Set it once in the user file to reach every repo with this component.',
          ),
      })
      .optional()
      .describe(
        'usage-check: the context-size FYI notices and the wind-down notice.',
      ),
    'worktree-retire': z
      .looseObject({
        archive: z
          .string()
          .optional()
          .describe(
            'The folder that worktree-retire archives in, as an absolute path or one that starts with ~/ (home-base-qxz04.31.12). Before a worktree is removed, its tmp/ folders and each ignored path that somebody accepted as junk are cloned to <archive>/<repo>/<worktree>/<stamp>/ and checked. It must be on the volume of the worktrees, or nothing is removed. USER file only. Absent (DEFAULT): ~/Dev/data/worktree-salvage.',
          ),
        archiveTmp: z
          .boolean()
          .optional()
          .describe(
            'false turns that archive off: tmp/ and what was accepted as junk then go for good, and the record lists their names. true (DEFAULT). A user config that cannot be read, or that holds another value here, archives. Nothing in the archive is ever deleted by worktree-retire. USER file only.',
          ),
        generated: z
          .record(z.string(), z.array(z.string()))
          .optional()
          .describe(
            'Folders that may go with a finished worktree without being saved, by repo folder name: {"health-logger-rn": ["artifacts/"]} (home-base-qxz04.31, check C9). Each is a path from the worktree root. worktree-retire still refuses one that holds an app, an archive or debug symbols, and lists what went. USER file only: a repo file cannot declare its own files deletable. Absent (DEFAULT): none, so such a folder keeps its worktree.',
          ),
        keep: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            'Worktrees that are never removed, each with the reason: {"health-logger-rn/sqlite-cache": "the only copy of the test data"} (check C17). The key is the repo folder name, a slash, and the worktree folder name. A key that is not one, or that names no worktree, holds every worktree it could mean until it is corrected, and makes a sweep exit 1. USER file only. Absent (DEFAULT): none.',
          ),
        remove: z
          .boolean()
          .optional()
          .describe(
            'true lets `worktree-retire finish` remove a finished worktree. false (DEFAULT): it does every check, prints what it would do and writes nothing. A user config that cannot be read counts as false. USER file only: a repo file cannot turn deletion on.',
          ),
        sweep: z
          .boolean()
          .optional()
          .describe(
            'true, together with remove: true, lets `worktree-retire sweep` remove finished worktrees that were idle for 3 days, in every repo in ~/Dev. false (DEFAULT): it only prints what it would do. USER file only.',
          ),
      })
      .optional()
      .describe('worktree-retire: which finished worktrees may be removed.'),
  })
  .describe('Per-component settings, keyed by component name.');

/** Schema for `<projectRoot>/justin-sdk.config.json`. */
export const projectConfigSchema = z
  .looseObject({
    componentConfig: componentConfigSchema.optional(),
    components: z
      .array(z.string())
      .optional()
      .describe(
        'The components this repo has, by their -setup names. OPTIONAL: absent means the `core` preset — every component applicable to this repo, computed at every read, so a repo tracks core as the registry grows. An EMPTY array is a different statement and is honoured as written: no components. Only `add` and `remove` write this key.',
      ),
    healthNotices: healthNoticesSchema.optional(),
    hooks: z
      .looseObject({
        dispatch: z
          .boolean()
          .optional()
          .describe(
            `HOOK DISPATCH (home-base-rtsx1, Justin 2026-10-17: "let's go with Q1 option A -- dispatcher in each repo"). DEFAULT TRUE since home-base-rtsx1.7 (Justin 2026-10-24): absent means on, \`false\` turns it off, and a config file that is missing or cannot be read means off, because per-handler entries work with every SDK version. When on, \`install\` writes ONE .claude/settings.json entry per event — \`${sdkRunAtProjectRoot('hook <Event>')}\`, run at the session's project root so a session working in an older checkout still runs this SDK, for UserPromptSubmit, PostToolUse [Bash], PostToolBatch and Stop — and takes back the per-handler entries it replaces (exact commands only; a hand-edited one is left in place and reported, because it would run twice). At runtime that entry reads this file, resolves the components, and runs the handlers they own, so adding a handler to an event already in the block needs no settings change. SessionStart is unchanged in both modes. Run \`bun run justin-sdk install\` after changing it.`,
          ),
      })
      .optional()
      .describe(
        'hooks: how the SDK writes its Claude Code hooks into this repo.',
      ),
    // home-base-bomy5.7.1: the type only. The FORMAT (1–12 of A-Z 0-9 -) is
    // checked by thread/config.ts, which names a bad value as a problem and
    // falls back to the repo name. A format rule here would make a bad tag a
    // schema violation, and a violating file contributes nothing at all: one
    // typo in the tag would switch every thread knob in the repo off.
    projectTag: z
      .string()
      .optional()
      .describe(
        'The short tag every session name of this repo starts with, written without brackets: "HOME" makes "[HOME] <title>" in thread status, the handoff block, the inbox, the threads TUI and the cmux workspace name (home-base-bomy5.7.1). 1 to 12 characters from A-Z, 0-9 and "-". Absent: the repo folder name, uppercased. A value that breaks the format is named as a config problem and the folder name is used. Read only from this repo’s own file, never the user file.',
      ),
  })
  .describe('Per-repo justin-sdk config, committed at the project root.');

/** Schema for `$XDG_CONFIG_HOME/justin-sdk/config.json`. */
export const userConfigSchema = z
  .looseObject({
    // The SAME block as the project file's. A component knob Justin wants on
    // for every repo (the `thread` group is the first, home-base-p1uj D6) has
    // to be settable once, machine-wide, rather than repo by repo — and it must
    // be the same shape in both files or the two would drift into dialects.
    componentConfig: componentConfigSchema.optional(),
    healthNotices: healthNoticesSchema.optional(),
    // User file only: the hooks it is about live in ~/.claude/settings.json,
    // which is one file per machine, not per repo.
    userLevelHooks: z
      .boolean()
      .optional()
      .describe(
        'Whether this machine should have the user-level hooks in ~/.claude/settings.json (`session-start --user-level` and `repo-state --hook --user-level`), which bring the repo-state block to repos NOT enrolled in justin-sdk (home-base-rtsx1.5, Justin 2026-10-22). Absent or true: yes, and doctor’s USER_LEVEL_SESSION_START check warns while they are missing. false: you chose not to install them, and that check passes with one line saying so. Delete the key to get the warning, and the JSON to paste, back.',
      ),
  })
  .describe(
    'User-level justin-sdk config: settings that should apply to every repo on this machine.',
  );

export type ProjectConfig = z.infer<typeof projectConfigSchema>;
export type UserConfig = z.infer<typeof userConfigSchema>;
export type HealthNoticesFileConfig = z.infer<typeof healthNoticesSchema>;

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

/**
 * How a config file read turned out. FIVE outcomes, deliberately distinct
 * (critical rule 6): "it parsed", "there is no file", "the bytes are not JSON",
 * "the JSON does not match the schema" and "the file is there but could not be
 * read" are five different facts, and only two of them are boring. None of them
 * is ever represented as an empty config.
 */
export type ConfigReadOutcome<T> =
  | {config: T; path: string; status: 'ok'}
  | {error: string; path: string; status: 'invalid-json'}
  | {error: string; path: string; status: 'unreadable'}
  | {issues: string[]; path: string; status: 'schema-violation'}
  | {path: string; status: 'absent'};

function formatIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return '(root)';
  return path.map((segment) => String(segment)).join('.');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The errno of a thrown fs error, when it has one. */
function errorCode(error: unknown): string | null {
  if (error == null || typeof error !== 'object' || !('code' in error)) {
    return null;
  }
  const code = (error as {code: unknown}).code;
  return typeof code === 'string' ? code : null;
}

/** False too when it cannot be told: then the file is unreadable, not absent. */
function nothingAt(path: string): boolean {
  try {
    return isAbsent(path);
  } catch {
    return false;
  }
}

/**
 * Read and validate one config file. Never throws.
 *
 * The read is attempted directly and the ERRNO decides the outcome, rather than
 * asking `existsSync` first: `existsSync` answers false for every failure it
 * meets, so an unreadable directory (a Claude sandbox, a permissions problem)
 * would masquerade as "the user has no config". Only ENOENT is absence, and only
 * when no link that leads nowhere caused it (home-base-qxz04.31.7, R4).
 */
function readConfigFile<T>(
  path: string,
  schema: z.ZodType<T>,
): ConfigReadOutcome<T> {
  let raw: string;
  try {
    // home-base-9uzxw.16: kept in memory until the file changes; any failure
    // of the memo reads the file as before, so the errno still decides.
    raw = readTextMemoized(path) ?? readFileSync(path, 'utf-8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT' && nothingAt(path)) {
      return {path, status: 'absent'};
    }
    return {error: errorMessage(error), path, status: 'unreadable'};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {error: errorMessage(error), path, status: 'invalid-json'};
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    return {
      issues: result.error.issues.map(
        (issue) => `${formatIssuePath(issue.path)}: ${issue.message}`,
      ),
      path,
      status: 'schema-violation',
    };
  }
  return {config: result.data, path, status: 'ok'};
}

/** Read `<projectRoot>/justin-sdk.config.json`. Never throws. */
export function readProjectConfig(
  projectRoot: string,
): ConfigReadOutcome<ProjectConfig> {
  return readConfigFile(projectConfigPath(projectRoot), projectConfigSchema);
}

/** Read `$XDG_CONFIG_HOME/justin-sdk/config.json`. Never throws. */
export function readUserConfig(
  env: EnvLike = process.env,
): ConfigReadOutcome<UserConfig> {
  return readConfigFile(userConfigPath(env), userConfigSchema);
}

/** True when the outcome is something a human should be told about. */
export function isConfigProblem(outcome: ConfigReadOutcome<unknown>): boolean {
  return outcome.status !== 'ok' && outcome.status !== 'absent';
}

/**
 * One human-readable line for an outcome, for doctor and the CLI. Problems
 * name the file and what is wrong with it; `absent` and `ok` say so plainly.
 */
export function describeConfigOutcome(
  outcome: ConfigReadOutcome<unknown>,
  options: {maxIssues?: number} = {},
): string {
  const maxIssues = options.maxIssues ?? 3;
  switch (outcome.status) {
    case 'absent':
      return `${outcome.path}: not present`;
    case 'invalid-json':
      return `${outcome.path}: not valid JSON (${outcome.error})`;
    case 'ok':
      return `${outcome.path}: valid`;
    case 'schema-violation': {
      const shown = outcome.issues.slice(0, maxIssues);
      const rest = outcome.issues.length - shown.length;
      return (
        `${outcome.path}: ${outcome.issues.length} schema violation${outcome.issues.length === 1 ? '' : 's'} — ` +
        shown.join('; ') +
        (rest > 0 ? ` (+${rest} more)` : '')
      );
    }
    case 'unreadable':
      return `${outcome.path}: could not be read (${outcome.error})`;
  }
}

// ---------------------------------------------------------------------------
// Resolved health-notices config
// ---------------------------------------------------------------------------

export interface SdkVersionKindConfig {
  promptTier: PromptTier;
  throttleMinutes: number;
}

export interface ResolvedHealthNoticesConfig {
  doctor: {
    intervalMinutes: number;
    promptTier: PromptTier;
    showOnPass: boolean;
    warnOncePerChange: boolean;
  };
  /**
   * Master switch. Settable in either file and forced to false by the env kill
   * switch (see resolveHealthNoticesConfig). Per-notice silencing is what
   * `promptTier: 1` is for; this is the whole layer at once.
   */
  enabled: boolean;
  sdkVersion: {
    checkIntervalMinutes: number;
    major: SdkVersionKindConfig;
    minor: SdkVersionKindConfig;
    patch: SdkVersionKindConfig;
  };
}

/**
 * The printed default of every `componentConfig` key, assembled from the
 * constants the owning components export (D3). `justin-sdk config schema` walks
 * this alongside the schema, so a key with no entry here prints no default — and
 * that absence is visible rather than silently rendered as "none".
 *
 * NOT a resolution layer: nothing merges against this object. Each component
 * resolves its own knobs against the same constants, which is why they are
 * imported rather than restated.
 */
export const DEFAULT_COMPONENT_CONFIG = {
  'file-audit': {enabled: FILE_AUDIT_ENABLED_DEFAULT},
  'hook-output': {oneLineMirror: ONE_LINE_MIRROR_DEFAULT},
  husky: {
    fullTsCheckEveryHours: FULL_TS_CHECK_EVERY_HOURS_DEFAULT,
    tsCheckInHook: TS_CHECK_IN_HOOK_DEFAULT,
    tsCheckOnCommit: TS_CHECK_ON_COMMIT_DEFAULT,
  },
  'job-health': {sessionNotice: false},
  // `name` has no printed default: it is derived from the origin URL.
  'local-install': {
    branch: LOCAL_INSTALL_DEFAULT_BRANCH,
    check: [],
    setup: [],
  },
  quiet: {sessionNotice: QUIET_SESSION_NOTICE_DEFAULT},
  thread: {
    answerUi: THREAD_DEFAULT_ANSWER_UI,
    autoCommit: THREAD_DEFAULT_AUTO_COMMIT,
    autoPush: THREAD_DEFAULT_AUTO_PUSH,
    budget: BUDGET_DEFAULTS,
    capture: THREAD_DEFAULT_CAPTURE,
    chainNames: THREAD_DEFAULT_CHAIN_NAMES,
    compactQuestions: THREAD_DEFAULT_COMPACT_QUESTIONS,
    dashboardUi: THREAD_DEFAULT_DASHBOARD_UI,
    defaultUsedPrompt: THREAD_DEFAULT_DEFAULT_USED_PROMPT,
    doneClosesCarried: THREAD_DEFAULT_DONE_CLOSES_CARRIED,
    draftsScanHook: THREAD_DEFAULT_DRAFTS_SCAN_HOOK,
    enabled: THREAD_DEFAULT_ENABLED,
    enforce: THREAD_DEFAULT_ENFORCE,
    enforceMinTurnMinutes: THREAD_DEFAULT_ENFORCE_MIN_TURN_MINUTES,
    enforceMode: THREAD_DEFAULT_ENFORCE_MODE,
    fullReportCommand: THREAD_DEFAULT_FULL_REPORT_COMMAND,
    handoff: HANDOFF_DEFAULTS,
    nameWorkspaces: THREAD_DEFAULT_NAME_WORKSPACES,
    nudge: THREAD_DEFAULT_NUDGE,
    openSince: THREAD_DEFAULT_OPEN_SINCE,
    pinnedProjects: THREAD_DEFAULT_PINNED_PROJECTS,
    privateRepos: [],
    quota: QUOTA_DEFAULTS,
    records: THREAD_DEFAULT_RECORDS,
    render: {emojiHeader: THREAD_DEFAULT_EMOJI_HEADER},
    repoDir: '~/Dev/threads',
    reportByMod: THREAD_DEFAULT_REPORT_BY_MOD,
    requestMessage: THREAD_DEFAULT_REQUEST_MESSAGE,
    sessionBeads: THREAD_DEFAULT_SESSION_BEADS,
    sessionLine: THREAD_DEFAULT_SESSION_LINE,
    spawn: SPAWN_DEFAULTS,
    stages: THREAD_DEFAULT_STAGES,
    tabRecord: THREAD_DEFAULT_TAB_RECORD,
    titleSummary: THREAD_DEFAULT_TITLE_SUMMARY,
    triageLinks: THREAD_DEFAULT_TRIAGE_LINKS,
    trimGuard: THREAD_DEFAULT_TRIM_GUARD,
    workspaceDescription: THREAD_DEFAULT_WORKSPACE_DESCRIPTION,
    // No `startOnSessionStart`: deprecated, no effect, so no default to print
    // (home-base-39co9 D2).
  },
  'time-check': {
    enabled: TIME_CHECK_DEFAULTS.enabled,
    gapHours: TIME_CHECK_DEFAULTS.gapHours,
    notifyOnNewDayBoundaryHour: TIME_CHECK_DEFAULTS.notifyOnNewDayBoundaryHour,
  },
  'tool-installs': {sessionNotice: TOOL_INSTALLS_SESSION_NOTICE_DEFAULT},
  'tool-summaries': {enabled: TOOL_SUMMARIES_ENABLED_DEFAULT, tools: []},
  'usage-check': {
    enabled: USAGE_CHECK_DEFAULTS.enabled,
    fyiToModel: USAGE_CHECK_DEFAULTS.fyiToModel,
    reArmDropFraction: USAGE_CHECK_DEFAULTS.reArmDropFraction,
    // `roles.player` has no default of its own: absent means "inherit the
    // top-level value", so printing one would document a value that does not
    // exist.
    setpoints: USAGE_CHECK_DEFAULTS.setpoints,
    shortNotices: USAGE_CHECK_DEFAULTS.shortNotices,
    wrapUpAt: USAGE_CHECK_DEFAULTS.wrapUpAt,
  },
  'worktree-retire': {
    archive: '~/Dev/data/worktree-salvage',
    archiveTmp: true,
    generated: {},
    keep: {},
    remove: false,
    sweep: false,
  },
} as const;

/** Justin's numbers, in MINUTES (home-base-uxwc D2). */
export const DEFAULT_HEALTH_NOTICES: ResolvedHealthNoticesConfig = {
  doctor: {
    intervalMinutes: 60,
    promptTier: 3,
    showOnPass: false,
    warnOncePerChange: true,
  },
  enabled: true,
  sdkVersion: {
    checkIntervalMinutes: 60,
    major: {promptTier: 4, throttleMinutes: 1440},
    minor: {promptTier: 3, throttleMinutes: 60},
    patch: {promptTier: 2, throttleMinutes: 60},
  },
};

function mergeKind(
  base: SdkVersionKindConfig,
  layer: {promptTier?: unknown; throttleMinutes?: unknown} | undefined,
): SdkVersionKindConfig {
  return {
    promptTier:
      (layer?.promptTier as PromptTier | undefined) ?? base.promptTier,
    throttleMinutes:
      (layer?.throttleMinutes as number | undefined) ?? base.throttleMinutes,
  };
}

/**
 * Apply one file's `healthNotices` block over a resolved config, FIELD BY
 * FIELD: a block that names only `minor.promptTier` leaves every other value
 * exactly as the layer beneath it had it.
 */
function mergeHealthNotices(
  base: ResolvedHealthNoticesConfig,
  layer: HealthNoticesFileConfig | null,
): ResolvedHealthNoticesConfig {
  if (layer == null) return base;
  const sdkVersion = layer.sdkVersion;
  const doctor = layer.doctor;
  return {
    doctor: {
      intervalMinutes: doctor?.intervalMinutes ?? base.doctor.intervalMinutes,
      promptTier: doctor?.promptTier ?? base.doctor.promptTier,
      showOnPass: doctor?.showOnPass ?? base.doctor.showOnPass,
      warnOncePerChange:
        doctor?.warnOncePerChange ?? base.doctor.warnOncePerChange,
    },
    enabled: layer.enabled ?? base.enabled,
    sdkVersion: {
      checkIntervalMinutes:
        sdkVersion?.checkIntervalMinutes ??
        base.sdkVersion.checkIntervalMinutes,
      major: mergeKind(base.sdkVersion.major, sdkVersion?.major),
      minor: mergeKind(base.sdkVersion.minor, sdkVersion?.minor),
      patch: mergeKind(base.sdkVersion.patch, sdkVersion?.patch),
    },
  };
}

/**
 * A file contributes its block only when the whole file validated. A broken
 * file is NOT half-applied: half a config is a config nobody wrote.
 *
 * The breakage is not swallowed — the CONFIG_SCHEMA doctor check reports it by
 * name. This function's job is to keep a typo from silently changing behaviour,
 * not to report it.
 */
function layerFrom(
  outcome: ConfigReadOutcome<{healthNotices?: HealthNoticesFileConfig}>,
): HealthNoticesFileConfig | null {
  if (outcome.status !== 'ok') return null;
  return outcome.config.healthNotices ?? null;
}

/**
 * The same resolution, for a caller that has ALREADY read both files
 * (home-base-uxwc.5 F9).
 *
 * The health-notice middleware needs the project config for a second reason —
 * whether the repo is enrolled at all — and reading, parsing and zod-validating
 * it twice per command is pure waste. This is where the merge actually lives;
 * {@link resolveHealthNoticesConfig} is the convenience wrapper for everyone
 * who has not read them.
 */
export function resolveHealthNoticesConfigFrom(options: {
  env?: EnvLike;
  project: ConfigReadOutcome<{healthNotices?: HealthNoticesFileConfig}>;
  user: ConfigReadOutcome<{healthNotices?: HealthNoticesFileConfig}>;
}): ResolvedHealthNoticesConfig {
  const env = options.env ?? process.env;
  const withUser = mergeHealthNotices(
    DEFAULT_HEALTH_NOTICES,
    layerFrom(options.user),
  );
  const resolved = mergeHealthNotices(withUser, layerFrom(options.project));

  const ci = env.CI;
  const killed =
    env[HEALTH_NOTICES_ENV_VAR] === 'off' ||
    (ci != null && ci.length > 0) ||
    env.CLAUDE_CODE_REMOTE === 'true';

  return killed ? {...resolved, enabled: false} : resolved;
}

/**
 * DEFAULTS ← user file ← project file, merged per field, then the env kill
 * switch (D2).
 *
 * Off in CI and in remote Claude Code sessions because both are non-interactive
 * and neither can act on the notice: the point is to nudge Justin at a
 * keyboard, not to spend a network call on a build agent.
 */
export function resolveHealthNoticesConfig(
  projectRoot: string,
  env: EnvLike = process.env,
): ResolvedHealthNoticesConfig {
  return resolveHealthNoticesConfigFrom({
    env,
    project: readProjectConfig(projectRoot),
    user: readUserConfig(env),
  });
}

// ---------------------------------------------------------------------------
// `justin-sdk config schema`
// ---------------------------------------------------------------------------

/** The subset of JSON Schema the renderer walks. */
interface JsonSchemaNode {
  anyOf?: JsonSchemaNode[];
  description?: string;
  enum?: unknown[];
  items?: JsonSchemaNode;
  properties?: Record<string, JsonSchemaNode>;
  /** Keys of `properties` that must be present. Emitted by z.toJSONSchema. */
  required?: string[];
  type?: string | string[];
}

/** JSON Schema for both config files, as one object. */
export function configSchemaJson(): {
  project: unknown;
  user: unknown;
} {
  return {
    project: z.toJSONSchema(projectConfigSchema),
    user: z.toJSONSchema(userConfigSchema),
  };
}

export interface SchemaKeyLine {
  /** JSON rendering of the resolved default, or null where there is none. */
  defaultValue: string | null;
  description: string | null;
  /** Dotted path, e.g. `healthNotices.sdkVersion.minor.promptTier`. */
  key: string;
  /** Must be present, or the WHOLE file is a schema violation (uxwc.5 F12b). */
  required: boolean;
  type: string;
}

/**
 * `z.nullable()` renders as `anyOf: [<the real schema>, {type: 'null'}]`, which
 * hides both the type AND the nested properties of whatever was wrapped. Peel
 * that one shape off so a nullable block is still documented key by key, and
 * carry the wrapper's description onto the branch (zod puts it there).
 */
function unwrapNullable(node: JsonSchemaNode): {
  node: JsonSchemaNode;
  nullable: boolean;
} {
  const branches = node.anyOf;
  if (branches?.length !== 2) return {node, nullable: false};
  const nullIndex = branches.findIndex((branch) => branch.type === 'null');
  if (nullIndex === -1) return {node, nullable: false};
  const other = branches[1 - nullIndex];
  if (other == null) return {node, nullable: false};
  return {
    node: {...other, description: node.description ?? other.description},
    nullable: true,
  };
}

function jsonSchemaType(node: JsonSchemaNode): string {
  const {node: inner, nullable} = unwrapNullable(node);
  const suffix = nullable ? '|null' : '';
  if (inner.enum != null) {
    return inner.enum.map((value) => JSON.stringify(value)).join('|') + suffix;
  }
  if (Array.isArray(inner.type)) return inner.type.join('|') + suffix;
  if (inner.type === 'array') {
    return (
      `${inner.items != null ? jsonSchemaType(inner.items) : 'unknown'}[]` +
      suffix
    );
  }
  return (inner.type ?? 'any') + suffix;
}

/** Drill into a defaults object by one key; null once the path runs out. */
function defaultAt(defaults: unknown, key: string): unknown {
  if (defaults == null || typeof defaults !== 'object') return null;
  const value = (defaults as Record<string, unknown>)[key];
  return value === undefined ? null : value;
}

/**
 * Flatten a JSON Schema into one line per key, DERIVED from the schema — never
 * a hand-typed list, so a new field cannot be added without documenting itself.
 */
export function describeSchemaKeys(
  node: JsonSchemaNode,
  options: {defaults?: unknown; prefix?: string} = {},
): SchemaKeyLine[] {
  const prefix = options.prefix ?? '';
  const lines: SchemaKeyLine[] = [];
  for (const [key, rawChild] of Object.entries(node.properties ?? {})) {
    const dotted = prefix === '' ? key : `${prefix}.${key}`;
    const childDefault = defaultAt(options.defaults, key);
    const {node: child} = unwrapNullable(rawChild);
    const isBlock = child.properties != null;
    lines.push({
      defaultValue:
        !isBlock && childDefault != null ? JSON.stringify(childDefault) : null,
      description: child.description ?? null,
      key: dotted,
      required: node.required?.includes(key) ?? false,
      type: jsonSchemaType(rawChild),
    });
    if (isBlock) {
      lines.push(
        ...describeSchemaKeys(child, {defaults: childDefault, prefix: dotted}),
      );
    }
  }
  return lines;
}

function renderSection(
  heading: string,
  path: string,
  purpose: string,
  schema: z.ZodType,
): string[] {
  const keys = describeSchemaKeys(z.toJSONSchema(schema) as JsonSchemaNode, {
    defaults: {
      componentConfig: DEFAULT_COMPONENT_CONFIG,
      healthNotices: DEFAULT_HEALTH_NOTICES,
      hooks: {dispatch: HOOK_DISPATCH_DEFAULT},
    },
  });
  const width = keys.reduce((max, line) => Math.max(max, line.key.length), 0);
  const out = [`${heading}  ${path}`, `  ${purpose}`, ''];
  for (const line of keys) {
    const annotations = [
      line.type,
      line.required ? 'required' : null,
      line.defaultValue != null ? `default ${line.defaultValue}` : null,
      line.description,
    ].filter((part): part is string => part != null);
    out.push(`  ${line.key.padEnd(width)}  ${annotations.join('  ·  ')}`);
  }
  out.push('');
  return out;
}

/** The human-readable output of `justin-sdk config schema`. */
export function renderConfigSchema(
  options: {env?: EnvLike; projectRoot?: string} = {},
): string {
  const env = options.env ?? process.env;
  const projectRoot = options.projectRoot ?? process.cwd();
  const core = coreConfigNames(projectRoot);
  const lines = [
    'justin-sdk config files. Unknown keys are ALWAYS allowed (a newer SDK’s config must not fail an older one); a known key with the wrong type is a violation, which `justin-sdk doctor` reports as CONFIG_SCHEMA.',
    'NO key is required. `{}` is a complete, valid project config: every key below either has the default shown or means "inherit". A file that fails validation contributes NOTHING — not half of itself — so a wrong-typed key costs you the whole file’s settings, and doctor names it.',
    '',
    `\`components\` is optional, and absent means the \`core\` preset. In ${projectRoot} core is ${core.length} component(s):`,
    `    ${core.join(', ')}`,
    '',
    ...renderSection(
      'PROJECT',
      projectConfigPath(projectRoot),
      'Committed, per-repo. Written by base-setup and the component installers.',
      projectConfigSchema,
    ),
    ...renderSection(
      'USER',
      userConfigPath(env),
      'Not committed, applies to every repo on this machine. Create it by hand.',
      userConfigSchema,
    ),
    'healthNotices resolves DEFAULTS ← user file ← project file, field by field, and is switched off entirely by JUSTIN_SDK_HEALTH_NOTICES=off, by CI, or by CLAUDE_CODE_REMOTE=true.',
  ];
  return lines.join('\n');
}
