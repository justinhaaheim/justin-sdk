#!/usr/bin/env bun

/**
 * justin-sdk CLI
 *
 * Cross-project tooling for Justin's projects.
 * Provides doctor checks, signal (code quality) checks, and more.
 */

import {readFileSync} from 'node:fs';
import yargs from 'yargs';
import {hideBin} from 'yargs/helpers';

import {
  ADD_TARGETS,
  COMPONENTS,
  corePresetHelpText,
  PRESET_NAMES,
  runAdd,
} from './add';
import {runBeadsRebuildDryRun} from './beads-rebuild-dryrun';
import {reportCliFailure} from './cli-failure';
import {COMPONENT_NAMES} from './component-registry';
import {runDoctor} from './doctor';
import {writeStdout} from './write-stdout';
import {runEasUpdate} from './eas-update';
// By reference, like signing-guard: command.ts loads each handler on demand,
// and cli.ts answers `file-audit hook` before this tree loads
// (home-base-n1qy7.15.1).
import {fileAuditCommand} from './file-audit/command';
// By reference, like file-audit: cli.ts answers `quiet hook` before this tree
// loads (home-base-9uobg.2).
import {quietCommand} from './quiet/command';
import {simAudioCommand} from './sim-audio/command';
// By reference, like sim-audio: each handler loads run.ts on demand.
import {toolCommand} from './tool-install/command';
import {runFix} from './fix';
import {forensicsCommand} from './forensics/command';
import {runInit} from './init';
import {
  answerHandoff,
  createHandoff,
  DISPOSITIONS,
  emit,
  parseCreateFlags,
  renderAnswer,
  renderCreate,
  renderValidate,
  resolveAnswers,
  validateHandoffs,
} from './justin-loop/handoff';
import {
  DEFAULT_OPTIONS as LOOP_DEFAULTS,
  runJustinLoop,
} from './justin-loop/runner';
import {runMigrateToPrime} from './migrate-to-prime';
// By reference, like worktree-retire: command.ts loads its handler on demand
// (home-base-pp1vx.1.2).
import {preCommitBeadsExportCommand} from './pre-commit-beads-export/command';
import {preCommitTsCheckCommand} from './pre-commit-ts-check/command';
import {runPrime} from './prime';
import {repoStatusCommand} from './repo-status/repo-status';
import {runRulesDiff} from './rules-diff';
import {runRulesUpdate} from './rules-update';
import {
  getSdkVersion,
  helpHeader,
  helpWrapWidth,
  UNKNOWN_VERSION,
} from './sdk-identity';
import {runRepoState, runSessionStart} from './session-start';
import {runSetupEnv} from './setup-env-command';
import {runSignal} from './signal';
// By reference, like pre-commit-ts-check: the handler loads signing-guard.ts
// on demand (home-base-di8c7.1).
import {signingGuardCommand} from './signing-guard-command';
import {runSkill} from './skill';
import {INSTALL_PAYLOAD_OPTION, runSweep} from './sweep';
import {runSyncRules} from './sync-rules';
// By reference, like repo-status. command.ts imports nothing but yargs TYPES
// and `await import`s each handler, so zod (and the whole thread module graph)
// stays off the eager path the time-check/usage-check hooks pay for.
import {threadCommand, usageNowCommand} from './thread/command';
import {runTimeCheck} from './time-check';
import {runUpdate} from './update';
import {runUsageCheck} from './usage-check';
import {worktreeNew} from './worktree-new';
// By reference, like thread: command.ts imports only yargs TYPES and loads each
// handler on demand (home-base-us739 D1).
import {worktreeRetireCommand} from './worktree-retire/command';
import {worktreeSalvageCommand} from './worktree-salvage/command';
import {xcodeDerivedDataCommand} from './xcode-derived-data/command';

// Handled before yargs: `--skill` is a bare flag, and `demandCommand(1)` would
// reject it. Mirrors the `tt --skill` convention.
if (hideBin(process.argv).includes('--skill')) {
  process.exit(runSkill());
}

/**
 * RETIRED HERE (epic home-base-dchjw.9, 2026-09-18). Each of these had served
 * its one-release grace period, and each now produces the ordinary yargs
 * unknown-command / unknown-option error — which is the point: a no-op that
 * silently accepts a dead spelling teaches callers it still works.
 *
 *  - `ralph`, rewritten into `justin-loop` before yargs saw it (1r6d.33 D1).
 *  - `worktree-setup`, the pre-j2n7 alias for `setup-env`.
 *  - `--lint` / `--js` / `--native`, the v170 tier flags accepted as hidden
 *    no-ops on `setup-env` and `worktree-new`.
 *
 * The SDK-owned caller of the dead spellings — the `.husky/post-checkout`
 * preamble template — was moved to `setup-env` in the same commit, so nothing
 * the SDK writes still types them.
 */
const ARGV = hideBin(process.argv);

/**
 * The health-notice middleware (home-base-uxwc D7).
 *
 * Runs before every command handler and prints, on STDERR only, at most one
 * two-line notice that a newer justin-sdk exists. Everything about it is
 * defensive:
 *
 *  - WRAPPED IN try/catch that swallows. A notice must never be able to fail a
 *    command, and this runs in front of ALL of them.
 *  - `await import`ed, not imported at the top of this file, so the eager
 *    module graph the `time-check` / `usage-check` hooks pay for does not grow.
 *    health-notices.ts itself imports only node builtins at its top for the
 *    same reason: a NEVER command loads that one file, reads the table, and
 *    returns without ever loading zod (measured 2026-09-10 with a resolution
 *    shim). `semver` is a separate matter — worktree-hydration.ts already
 *    imports it statically, so it was on this path before any of this.
 *  - yargs resolves `--help` and rejects unknown commands BEFORE middleware
 *    (measured 2026-09-10), so neither path can reach this.
 */
async function healthNoticeMiddleware(argv: {
  _: readonly (number | string)[];
}): Promise<void> {
  try {
    const {
      callsiteTier,
      commandNameFromArgv,
      findProjectRoot,
      maybeNotifySdkVersion,
      NOTICE_FETCH_TIMEOUT_MS,
      resolveHealthNoticesContext,
      runDoctorHeartbeat,
    } = await import('./health-notices');
    const commandName = commandNameFromArgv(argv._);
    if (callsiteTier(commandName) == null) return;
    // THE REPO, not the directory (uxwc.5 F2): everything below is keyed by
    // project root, so resolving it from cwd is what makes a notice throttled
    // and a heartbeat due once per REPO rather than once per subdirectory.
    const projectRoot = findProjectRoot(process.cwd());
    // Config, enrollment and the writability probe, measured ONCE for both
    // probes (F9) — each of them used to do its own.
    const context = await resolveHealthNoticesContext({projectRoot});
    // A SHORTER fetch timeout than `justin-sdk update` gets (F7): this one is
    // an errand in front of a command Justin asked for, not the job itself.
    await maybeNotifySdkVersion({
      commandName,
      ...context,
      timeoutMs: NOTICE_FETCH_TIMEOUT_MS,
    });
    // AWAITED, not detached (home-base-uxwc.3 decision 1). Doctor measures
    // 0.35-1.2s and runs at most once per repo per interval; detaching it would
    // make the stderr ordering nondeterministic and throw away the exit code
    // that decides whether anything is printed at all. It runs AFTER the
    // version notice so the two never interleave, and inside the same catch —
    // neither is ever worth a failed command.
    await runDoctorHeartbeat({commandName, ...context});
  } catch {
    // A health notice is never worth a failed command.
  }
}

/**
 * D4's identity contract, in three parts.
 *
 *  - `.version()` is passed EXPLICITLY. Left to itself, yargs reads the
 *    package.json nearest its own hoisted install, which in a consumer repo is
 *    that repo's package.json — `justin-sdk --version` printed `0.5.0` in
 *    ~/Dev/prompts and `0.2.0` in home-base (measured 2026-09-16).
 *  - `HELP_HEADER` is the first line of `--help`: version plus the directory
 *    this file is running from, which is the only thing that distinguishes a
 *    pinned tarball from a bunx cache dir from home-base/pkg/justin-sdk.
 *  - `.wrap()` exists so that header survives. See helpWrapWidth.
 */
const HELP_HEADER = helpHeader('justin-sdk', import.meta.dirname);

void yargs(ARGV)
  .scriptName('justin-sdk')
  .usage(`${HELP_HEADER}\n\n$0 <command>`)
  .version(getSdkVersion() ?? UNKNOWN_VERSION)
  .alias('v', 'version')
  .wrap(helpWrapWidth(HELP_HEADER, Math.min(80, process.stdout.columns ?? 80)))
  .middleware(healthNoticeMiddleware)
  .command(
    'doctor',
    'Run environment checks based on justin-sdk.config.json components',
    (y) =>
      y
        .option('fix', {
          default: false,
          describe: 'Attempt to auto-fix failures',
          type: 'boolean',
        })
        .option('quiet', {
          default: false,
          describe: 'Summary only (one-liner on all-pass)',
          type: 'boolean',
        })
        .option('yes', {
          alias: 'y',
          default: false,
          describe:
            'Pre-approve fixes that modify system state (installs, global packages). Without this, those fixes are reported but skipped.',
          type: 'boolean',
        }),
    async (argv) => {
      const exitCode = await runDoctor(process.cwd(), {
        fix: argv.fix,
        quiet: argv.quiet,
        yes: argv.yes,
      });
      process.exit(exitCode);
    },
  )
  // A command GROUP, not a bare command: `config get`/`config set` are the
  // obvious next members (home-base-uxwc D9). Bare `config` prints its own help
  // via demandCommand rather than guessing which subcommand was meant.
  .command(
    'config',
    'Inspect the justin-sdk config files — the committed per-repo justin-sdk.config.json and the user-level ~/.config/justin-sdk/config.json.',
    (y) =>
      y
        .command(
          'schema',
          'Print every key of both config files with its type, resolved default and description. Derived from the schemas themselves, so it cannot drift from what is actually accepted.',
          (yy) =>
            yy.option('json', {
              default: false,
              describe:
                'Print JSON Schema for both files as {project, user} instead of the human-readable tree.',
              type: 'boolean',
            }),
          async (argv) => {
            // Lazy so `sdk-config` (and its 12-13ms of zod) stays out of the
            // CLI's eager module graph — the time-check/usage-check hooks pay
            // for anything imported at the top of this file.
            const {configSchemaJson, renderConfigSchema} = await import(
              './sdk-config'
            );
            await writeStdout(
              `${
                argv.json
                  ? JSON.stringify(configSchemaJson(), null, 2)
                  : renderConfigSchema({projectRoot: process.cwd()})
              }\n`,
            );
            process.exit(0);
          },
        )
        .demandCommand(1, 'Please specify a config subcommand'),
    () => {
      /* unreachable: demandCommand(1) above refuses a bare `config` */
    },
  )
  .command(
    'signal',
    'Run code quality checks from package.json signal-source:* scripts',
    (y) =>
      y
        .option('quiet', {
          default: false,
          describe: 'Summary only (one-liner on all-pass)',
          type: 'boolean',
        })
        .option('serial', {
          default: false,
          describe: 'Run checks sequentially instead of in parallel',
          type: 'boolean',
        }),
    async (argv) => {
      const exitCode = await runSignal(process.cwd(), {
        quiet: argv.quiet,
        serial: argv.serial,
      });
      process.exit(exitCode);
    },
  )
  .command(
    'fix',
    'Auto-fix code from package.json fix-source:* scripts (eslint --fix, prettier --write). Runs serially and mutates files. Distinct from doctor, which fixes scaffolding (configs/deps), not code.',
    (y) =>
      y.option('quiet', {
        default: false,
        describe: 'Summary only (one-liner on all-pass)',
        type: 'boolean',
      }),
    async (argv) => {
      const exitCode = await runFix(process.cwd(), {
        quiet: argv.quiet,
      });
      process.exit(exitCode);
    },
  )
  .command(
    'add <components..>',
    `Add one or more justin-sdk components (or the preset ${PRESET_NAMES.join(', ')}) to the current project and record them in justin-sdk.config.json`,
    (y) =>
      y
        .positional('components', {
          array: true,
          choices: ADD_TARGETS,
          // Computed against the CWD, so `add --help` tells you what `core`
          // means HERE rather than reciting a list that has drifted (D3).
          describe: `Components to add, and/or \`core\`. ${corePresetHelpText(process.cwd())}`,
          type: 'string',
        })
        .option('commit', {
          default: false,
          describe:
            'Create a git commit at the end (single-component beads only). Default is off — pass --commit to opt in. Without it, files change in the working tree but nothing is committed, so you can run it like a dry run and inspect the diff first. More than one component is always no-commit and ignores this flag.',
          type: 'boolean',
        })
        .option('force', {
          default: false,
          describe:
            "Overwrite hand-modified files (currently: scripts/setup-env.ts) that differ from the SDK template and don't match a known-old hash",
          type: 'boolean',
        })
        .option('yes', {
          alias: 'y',
          default: false,
          describe:
            'Authorises exactly one deletion, in `beads` and nowhere else: after a legacy .beads/ has been MOVED to .beads.legacy-<timestamp>/ and its issues imported and counted back, delete that moved directory. Without it the moved directory is kept forever and you delete it yourself. It never licenses deleting anything the run could not verify.',
          type: 'boolean',
        }),
    async (argv) => {
      const exitCode = await runAdd(argv.components! ?? [], {
        commit: argv.commit,
        force: argv.force,
        projectRoot: process.cwd(),
        yes: argv.yes,
      });
      process.exit(exitCode);
    },
  )
  .command(
    'remove <components..>',
    'Remove one or more justin-sdk components from the current project. Deletes a file ONLY when its bytes are identical to what the component would write now, and an appended entry (script, ignore line, hook, config block) only on an exact match; anything else is reported and left in place.',
    (y) =>
      y
        .positional('components', {
          array: true,
          choices: COMPONENTS as readonly string[],
          describe:
            'Components to remove. base-setup cannot be removed — every component applies it.',
          type: 'string',
        })
        .option('dry-run', {
          default: false,
          describe:
            'Print every file, line, script, hook and config key with its verdict (would remove / left in place) and change nothing. The same code path as the real run, minus the writes.',
          type: 'boolean',
        }),
    async (argv) => {
      const {runRemove} = await import('./remove');
      process.exit(
        runRemove(argv.components! ?? [], {
          dryRun: argv['dry-run'],
          projectRoot: process.cwd(),
        }),
      );
    },
  )
  .command(
    'install',
    'Reconcile this repo against justin-sdk.config.json: install what it lists and the repo lacks, and re-apply the rest. It NEVER removes — anything on disk that the config does not list is named and kept, and taking it out is `remove <name…>` or `install --prune`. An absent `components` key means the core preset.',
    (y) =>
      y
        .option('dry-run', {
          default: false,
          describe: 'Print the plan and change nothing',
          type: 'boolean',
        })
        .option('prune', {
          default: false,
          describe:
            'ALSO remove components that are on disk but absent from justin-sdk.config.json#components, under the same identity rules as `remove` (byte-identical files, exact-match entries; everything else reported and left). Read the plan first with `--prune --dry-run`.',
          type: 'boolean',
        })
        .option('force', {
          default: false,
          describe: 'Pass --force to the underlying installers',
          type: 'boolean',
        })
        .option('quiet', {
          default: false,
          describe: 'Suppress non-error output',
          type: 'boolean',
        }),
    async (argv) => {
      const {runInstall} = await import('./install');
      const exitCode = await runInstall({
        dryRun: argv['dry-run'],
        force: argv.force,
        projectRoot: process.cwd(),
        prune: argv.prune,
        quiet: argv.quiet,
      });
      process.exit(exitCode);
    },
  )
  .command(
    'list',
    'List every justin-sdk component with its purpose, whether it is installed here, whether it applies to this repo, and whether the config asks for it',
    (y) => y,
    async () => {
      const {runList} = await import('./list');
      process.exit(runList(process.cwd()));
    },
  )
  .command(
    'init',
    'Enrol a repo: write justin-sdk.config.json, declare the SDK devDependency (tag verified on the remote) and add the shared package.json scripts. NO components — `add core` installs every component that applies to the repo, and `add <name…>` picks specific ones.',
    (y) =>
      y
        .option('components', {
          describe:
            'Comma-separated components to LIST in the new config (they are not installed — run `install`). Omit this and the config has no `components` key, which means it tracks the `core` preset as the registry grows.',
          type: 'string',
        })
        .option('allow-dirty', {
          default: false,
          describe: 'Allow running with uncommitted changes',
          type: 'boolean',
        })
        .option('commit', {
          default: false,
          describe:
            'Create a single git commit at the end. Default is off — pass --commit to opt in. Without it, files change in the working tree but nothing is committed, so you can inspect the diff first.',
          type: 'boolean',
        })
        .option('force', {
          default: false,
          describe: 'Pass --force to underlying add commands',
          type: 'boolean',
        }),
    async (argv) => {
      const components =
        argv.components == null
          ? undefined
          : String(argv.components)
              .split(',')
              .map((name) => name.trim())
              .filter((name) => name.length > 0);
      const exitCode = await runInit({
        allowDirty: argv['allow-dirty'],
        components,
        force: argv.force,
        noCommit: !argv.commit,
        projectRoot: process.cwd(),
      });
      process.exit(exitCode);
    },
  )
  .command(
    'update',
    "Sync this project to the SDK's current pinned state (re-applies all components)",
    (y) =>
      y
        .option('self-update', {
          default: true,
          describe:
            'Bump the SDK in devDependencies first, then re-exec the new CLI (use --no-self-update to skip)',
          type: 'boolean',
        })
        .option('commit', {
          default: false,
          describe:
            'Create a single git commit at the end. Default is off — pass --commit to opt in.',
          type: 'boolean',
        })
        .option('allow-dirty', {
          default: false,
          describe:
            'Allow running with uncommitted changes (commit step still respects --commit)',
          type: 'boolean',
        })
        .option('dry-run', {
          default: false,
          describe: 'Print the plan without writing',
          type: 'boolean',
        })
        .option('force', {
          default: false,
          describe: 'Pass --force to underlying add commands',
          type: 'boolean',
        })
        .option('quiet', {
          default: false,
          describe: 'Suppress non-error output',
          type: 'boolean',
        }),
    async (argv) => {
      const exitCode = await runUpdate({
        allowDirty: argv['allow-dirty'],
        dryRun: argv['dry-run'],
        force: argv.force,
        noCommit: !argv.commit,
        noSelfUpdate: !argv['self-update'],
        projectRoot: process.cwd(),
        quiet: argv.quiet,
      });
      process.exit(exitCode);
    },
  )
  .command(
    'eas-update <channel> [changelog..]',
    'Publish an EAS update with a standardized, disambiguating message (<dynamicVersion>-<branch> (<runtime> runtime) - <changelog>). Reads dynamic-version.local.json in the cwd (run `bun run prebuild` first); environment resolves from APP_VARIANT.',
    (y) =>
      y
        .positional('channel', {
          describe: 'EAS channel (development / preview / production)',
          type: 'string',
        })
        .positional('changelog', {
          array: true,
          describe: 'Changelog text; defaults to the latest commit subject',
          type: 'string',
        })
        .option('platform', {
          default: 'ios',
          describe: 'EAS platform',
          type: 'string',
        }),
    (argv) => {
      const changelog = (argv.changelog ?? []).join(' ').trim();
      const exitCode = runEasUpdate(process.cwd(), {
        changelog: changelog !== '' ? changelog : null,
        channel: argv.channel!,
        platform: argv.platform,
      });
      process.exit(exitCode);
    },
  )
  .command(
    'mac-build',
    'Build this Expo app for the Mac as a "Designed for iPad" app, launch it through Xcode, and copy it out of DerivedData into ~/Applications/<Scheme>.app (a previous copy of the same app goes to the Trash). The variant, scheme and bundle id come from componentConfig["mac-build"] in justin-sdk.config.json; --variant <name> builds another variant named under its "variants" map. Run in the app repo, via its build:mac / mac / build:mac:no-launch / mac:install scripts, e.g. `bun run build:mac -- --variant development`. Each signing step (every xcodebuild run, and Xcode\'s own build) first waits for an unlocked screen, because one that starts while the screen is locked makes Xcode delete its Apple account (home-base-di8c7); JUSTIN_SDK_SIGNING_GUARD=off turns that off. `mac-build --problems` lists the known Mac build problems and their fixes.',
    (y) =>
      y
        .option('skip-prebuild', {
          default: false,
          describe:
            'Incremental: skip `expo prebuild --clean` and let Xcode build alone. Only when nothing native changed (`bun run mac`).',
          type: 'boolean',
        })
        .option('launch', {
          default: true,
          describe:
            '--no-launch builds in the terminal only: no Xcode, no launch, no copy into ~/Applications (`bun run build:mac:no-launch`).',
          type: 'boolean',
        })
        .option('install-only', {
          default: false,
          describe:
            'Build nothing: copy the app Xcode last installed into ~/Applications (`bun run mac:install`).',
          type: 'boolean',
        })
        .option('dialog-check', {
          default: true,
          describe:
            'mac-build stops when Xcode shows a dialog, because while one is up Xcode may not answer and the workspace may not load (problem 8 in `--problems`): before it uses Xcode and after it rewrites ios/ (a modal window seen twice 3 s apart), and while the workspace loads (the same one for 30 s). --no-dialog-check turns all three off, for a window that is not a dialog: `bun run build:mac -- --no-dialog-check`.',
          type: 'boolean',
        })
        .option('variant', {
          describe:
            'Use this variant instead of the default: the top-level "variant" or a key of "variants" in componentConfig["mac-build"]. A name the config does not know is an error that shows the JSON to add, never a build of the default.',
          requiresArg: true,
          type: 'string',
        })
        .option('problems', {
          default: false,
          describe:
            'Print the known Mac build problems, each with the message you see, its cause and its fix (docs/mac-build-problems.md in the SDK), and do nothing else. Takes no other option.',
          type: 'boolean',
        })
        .check((argv) => {
          // yargs turns `--variant a --variant b` into an array and `--no-variant`
          // into false, whatever the declared type says.
          const variant: unknown = argv.variant;
          return variant === undefined || typeof variant === 'string'
            ? true
            : '--variant takes one variant name.';
        }),
    async (argv) => {
      // Lazy: mac-install.ts uses zod, which must not be statically reachable
      // from this file (tests/health-notices-cli.test.ts).
      const {runMacBuild} = await import('./mac-build');
      const exitCode = runMacBuild(process.cwd(), {
        dialogCheck: argv['dialog-check'],
        installOnly: argv['install-only'],
        launch: argv.launch,
        problems: argv.problems,
        skipPrebuild: argv['skip-prebuild'],
        variant: argv.variant ?? null,
      });
      process.exit(exitCode);
    },
  )
  // justin-loop (home-base-1r6d.33): a session chain whose control channel IS a
  // committed handoff bead. Running the command with no subcommand RUNS the
  // loop; `handoff` and `handoff validate` are what a session inside the loop
  // calls. Print mode is gone: there is no `--mode`, no `--verdict-path` and no
  // `--json-schema` verdict any more, because the bead is the only channel (D2).
  .command(
    'justin-loop',
    'Run a chain of Claude Code sessions on one arc: each session hands its work to the next through a committed handoff bead, which is also what tells the runner whether to spawn a successor at all.',
    (y) =>
      y
        .command(
          'handoff',
          'Write this session’s handoff bead: what happened, and the successor’s starting instructions. Refuses a second open handoff from the same session. Prints the new bead id — and nothing else — on stdout.',
          (yy) =>
            yy
              // Subcommand FIRST so `handoff validate …` never falls through to
              // the creator. The creator's own options are deliberately declared
              // WITHOUT `demandOption`: options on a parent command apply to its
              // subcommands too, so a demanded --from would make `handoff
              // validate` unusable. parseCreateFlags does the demanding instead.
              .command(
                'validate [id]',
                'Re-check a handoff bead against the schema. With no id, checks every OPEN handoff bead. Exit 0 all valid (or none exist), 1 any invalid, 2 br unavailable.',
                (y3) =>
                  y3.positional('id', {
                    describe:
                      'One bead to check, closed ones included. Omit to check every open handoff bead.',
                    type: 'string',
                  }),
                (argv) => {
                  process.exit(
                    emit(
                      renderValidate(
                        validateHandoffs(process.cwd(), argv.id ?? null),
                      ),
                    ),
                  );
                },
              )
              // D16 (home-base-1r6d.33.7): the resume path for a BLOCKED
              // handoff, which stops the loop and stays open as the question
              // waiting for Justin. Answering it here is what makes the bead
              // eligible for the start-of-run pickup again — the runner grew no
              // second gate for "answered" beads.
              .command(
                'answer <id>',
                'Answer a BLOCKED handoff bead: folds your answers into its `next`, flips it to `continue`, and prints the command that restarts the arc from it. Refuses anything that is not an open, readable, blocked handoff.',
                (y3) =>
                  y3
                    .positional('id', {
                      describe: 'The blocked handoff bead to answer.',
                      type: 'string',
                    })
                    .option('answer', {
                      array: true,
                      describe:
                        'Your answer. Repeat it to answer several open questions IN ORDER, or give ONE to answer them all at once. Use --answer=… so a value starting with "-" survives.',
                      type: 'string',
                    })
                    .option('answer-file', {
                      describe:
                        'Read the answer from a file instead — the sane path for a multi-paragraph answer, which is miserable to quote on a command line. With neither flag, the answer is read from stdin.',
                      type: 'string',
                    }),
                (argv) => {
                  const resolved = resolveAnswers(
                    {
                      answer: argv.answer,
                      answerFile: argv['answer-file'],
                      stdinIsTty: process.stdin.isTTY === true,
                    },
                    (path) => readFileSync(path, 'utf-8'),
                    () => readFileSync(0, 'utf-8'),
                  );
                  if (!resolved.ok) {
                    for (const err of resolved.errors) console.error(err);
                    console.error('No bead was changed.');
                    process.exit(1);
                  }
                  process.exit(
                    emit(
                      renderAnswer(
                        answerHandoff(
                          process.cwd(),
                          argv.id!,
                          resolved.answers,
                        ),
                      ),
                    ),
                  );
                },
              )
              .option('from', {
                describe:
                  'The session label the runner gave this session. Identity: only one OPEN handoff may exist per label.',
                type: 'string',
              })
              .option('disposition', {
                choices: DISPOSITIONS,
                describe:
                  'continue = boot a successor from --next; done = the arc is finished, stop; blocked = only Justin can answer --open-question, stop.',
                type: 'string',
              })
              .option('arc', {
                describe: 'Epic/bead id or short name for this arc of work.',
                type: 'string',
              })
              .option('worktree', {
                describe:
                  'ABSOLUTE path to the worktree the successor must work in.',
                type: 'string',
              })
              .option('branch', {
                describe: 'Branch to work on.',
                type: 'string',
              })
              .option('state', {
                describe: '2–4 sentences: where things stand right now.',
                type: 'string',
              })
              .option('next', {
                describe:
                  'The successor’s FULL starting instructions — this text becomes its prompt verbatim. Required for every disposition; for done/blocked it is what a future session would need to know.',
                type: 'string',
              })
              .option('open-question', {
                array: true,
                describe:
                  'A question only Justin can answer. Repeatable. Use --open-question=… so a value starting with "-" survives.',
                type: 'string',
              })
              .option('context-tokens', {
                describe:
                  'Context tokens from the latest usage notice. Omit when unknown — it is recorded as null, never as 0.',
                type: 'number',
              }),
          (argv) => {
            const flags = parseCreateFlags({
              arc: argv.arc,
              branch: argv.branch,
              contextTokens: argv['context-tokens'],
              disposition: argv.disposition,
              from: argv.from,
              next: argv.next,
              openQuestions: argv['open-question'],
              state: argv.state,
              worktree: argv.worktree,
            });
            if (!flags.ok) {
              for (const err of flags.errors) console.error(err);
              console.error(
                'No handoff bead was created. See `justin-sdk justin-loop handoff --help`.',
              );
              process.exit(1);
            }
            process.exit(
              emit(renderCreate(createHandoff(process.cwd(), flags.input))),
            );
          },
        )
        .option('prompt', {
          defaultDescription: LOOP_DEFAULTS.prompt,
          describe:
            'Prompt for the FIRST session (a slash command works). Giving one explicitly makes this run an ASK: the start-of-run handoff scan still reports what is waiting, but does not put it in front of your prompt. Pass --pickup to start from the newest handoff anyway. Every LATER session is prompted with its predecessor’s handoff bead instead, never with this.',
          type: 'string',
        })
        .option('pickup', {
          default: LOOP_DEFAULTS.pickup,
          describe:
            'Start from the newest waiting handoff bead even though --prompt was given explicitly. Without --prompt this is already the behaviour.',
          type: 'boolean',
        })
        .option('label', {
          defaultDescription: 'derived from the prompt',
          describe:
            'Slug for this run’s session labels: <label>-1, <label>-2, … Normalised to [a-z0-9-] so it is safe unquoted in the --from the session contract writes. Omit to derive one from the prompt.',
          type: 'string',
        })
        .option('max-sessions', {
          default: LOOP_DEFAULTS.maxSessions,
          describe:
            'Chain length: how many sessions this run may spawn in total',
          type: 'number',
        })
        .option('max-iterations', {
          describe:
            'Deprecated alias for --max-sessions. Goes away in the next release.',
          hidden: true,
          type: 'number',
        })
        .option('timeout-min', {
          default: LOOP_DEFAULTS.timeoutMin,
          describe:
            'Per-session wall-clock timeout in minutes. 0 (the default) is NONE: a session is bounded by the wind-down notice it gets at its wind-down threshold (usage-check wrapUpAt), not by the clock. When set, an expired session is stopped and CONFIRMED gone, and its handoff beads are then read exactly like any other ending — a valid handoff written before it hung is honoured rather than thrown away.',
          type: 'number',
        })
        .option('handoff-retries', {
          default: LOOP_DEFAULTS.handoffRetries,
          describe:
            'How many times a session that ended without a valid handoff bead is RESUMED and told to write one before the run gives up, files a bug bead and exits 2. 0 disables the demand and just stops the run.',
          type: 'number',
        })
        // D19 (home-base-4k2kc): the life daily run feature-detects this exact
        // name with `justin-loop --help | grep -- '--keep-final-session'`.
        .option('keep-final-session', {
          default: LOOP_DEFAULTS.keepFinalSession,
          describe:
            'Leave the run’s final session running, so you can keep talking to it, when its turn ended cleanly and no successor will be dispatched: its handoff says done, or it is the last session --max-sessions allows. Every other session is stopped as before: a blocked, timed-out or unreadable one, one followed by a successor, and one about to be told to hand off (--handoff-retries above 0). The ledger records the kept session as stop=kept, and the run summary names it with the command that stops it. The exit code and stop reason do not change.',
          type: 'boolean',
        })
        .option('handoff-settle-min', {
          default: LOOP_DEFAULTS.handoffSettleMin,
          describe:
            'MEASURED defect belt (D15): a `claude --bg` session can finish its turn — handoff bead written and committed — while its `claude agents` row stays `working` forever, and the runner then waits on a session that is already done. Set N to treat this session’s own valid open handoff bead as evidence it finished: if the row still is not `done` N minutes after that bead is first seen, the session is stopped, CONFIRMED gone, and its beads are read exactly like any other ending. 0 (the default) makes no scan at all. Settling can stop a session mid-commit, which is why it is opt-in.',
          type: 'number',
        })
        .check((argv) => {
          const settle = argv['handoff-settle-min'];
          // Negative is not "off" and not "immediately" — 0 is how you say off.
          if (!(settle >= 0)) {
            throw new Error('--handoff-settle-min must be 0 or greater');
          }
          return true;
        })
        .option('transcript-grace-min', {
          default: LOOP_DEFAULTS.transcriptGraceMin,
          describe:
            'A second liveness signal (home-base-ttjq8). After 5 unreadable `claude agents --json` polls in a row, the runner reads the session’s own transcript on each further unreadable poll, and keeps watching while it shows a turn or a subagent in flight whose newest activity is younger than N minutes. Otherwise the session ends as agents-unreadable, as before. --timeout-min still applies. 0 turns the signal off: the transcript is never read. The default 15 is the measured window in which a turn in flight still counts as working.',
          type: 'number',
        })
        .check((argv) => {
          const grace = argv['transcript-grace-min'];
          // Negative is not "off" and not "forever" — 0 is how you say off.
          if (!(grace >= 0)) {
            throw new Error('--transcript-grace-min must be 0 or greater');
          }
          return true;
        })
        .check((argv) => {
          const retries = argv['handoff-retries'];
          // Negative is not "unlimited" and not "none" — it is a number nobody
          // meant. Refuse rather than silently rounding it to one of them.
          if (!(retries >= 0)) {
            throw new Error('--handoff-retries must be 0 or greater');
          }
          return true;
        })
        // No default, and none wanted (home-base-1r6d.26, D3): omitted means a
        // blocked session waits for you indefinitely. Passing a number is how
        // you opt into a bound for an UNATTENDED run.
        .option('blocked-wait-min', {
          defaultDescription: 'wait indefinitely',
          describe:
            'Bound how long a blocked session waits for your answer before it is stopped. Omitted (the default) waits indefinitely — blocked means waiting for you, and the runner does not decide you took too long.',
          type: 'number',
        })
        .check((argv) => {
          const wait = argv['blocked-wait-min'];
          // 0 or a negative bound is not "no bound" — it is a value that would
          // silently stop every blocked session on the first poll. Refuse it
          // rather than guessing which the user meant.
          if (wait !== undefined && !(wait > 0)) {
            throw new Error(
              '--blocked-wait-min must be greater than 0 (omit it to wait indefinitely)',
            );
          }
          return true;
        })
        .option('poll-sec', {
          default: LOOP_DEFAULTS.pollSec,
          describe: 'Seconds between `claude agents --json` polls',
          type: 'number',
        })
        .option('stop-poll-sec', {
          default: LOOP_DEFAULTS.stopPollSec,
          describe:
            'Seconds between polls while CONFIRMING a stopped session has left `claude agents`',
          type: 'number',
        })
        .option('usage-gate', {
          default: LOOP_DEFAULTS.usageGate,
          describe:
            'Read your real /usage quota before every session and refuse to run when it cannot be read. Pass --no-usage-gate to skip the gate entirely — no /usage call is made and quota is reported as UNKNOWN, never 0%. Use it only when the spend is bounded up front (e.g. --max-sessions 1), not for long chains.',
          type: 'boolean',
        })
        .option('usage-retries', {
          default: LOOP_DEFAULTS.usageRetries,
          describe:
            'How many times a failed /usage read is tried again before the run fails closed: 10 s after the first failure, then 30 s apart. Each failed read is printed as it happens, and the stop reason names every one. 0 makes one read and stops on its failure. Applies to every read: the dry run, the gate before each session, and the re-check while paused.',
          type: 'number',
        })
        .check((argv) => {
          const retries = argv['usage-retries'];
          // A fraction or a negative is a number nobody meant: refuse it rather
          // than round it to some count of reads.
          if (!(Number.isInteger(retries) && retries >= 0)) {
            throw new Error(
              '--usage-retries must be a whole number, 0 or more',
            );
          }
          return true;
        })
        .option('session-stop-pct', {
          default: LOOP_DEFAULTS.sessionStopPct,
          describe:
            'Pause/exit when the 5-hour session window reaches this percent',
          type: 'number',
        })
        .option('weekly-stop-pct', {
          default: LOOP_DEFAULTS.weeklyStopPct,
          describe: 'Pause/exit when the weekly window reaches this percent',
          type: 'number',
        })
        .option('on-gate-hit', {
          choices: ['pause', 'exit'] as const,
          default: LOOP_DEFAULTS.onGateHit,
          describe: 'Wait for quota to reset, or stop the run',
          type: 'string',
        })
        .option('gate-poll-min', {
          default: LOOP_DEFAULTS.gatePollMin,
          describe: 'Minutes between (free) quota re-checks while paused',
          type: 'number',
        })
        .option('model', {
          default: LOOP_DEFAULTS.model,
          describe: 'Model for each session',
          type: 'string',
        })
        .option('permission-mode', {
          default: LOOP_DEFAULTS.permissionMode,
          describe: 'Permission mode for each session',
          type: 'string',
        })
        .option('no-progress-abort', {
          default: LOOP_DEFAULTS.noProgressAbort,
          describe:
            'Abort after this many consecutive sessions with no new commit',
          type: 'number',
        })
        .option('state-dir', {
          default: LOOP_DEFAULTS.stateDir,
          defaultDescription: '~/.local/state/justin-sdk/justin-loop',
          describe:
            'Where runs.jsonl is appended. Outside git on purpose — the facts you read live in the committed handoff beads.',
          type: 'string',
        })
        .option('dry-run', {
          default: false,
          describe: 'Show quota + what is waiting, and exit without spawning',
          type: 'boolean',
        }),
    async (argv) => {
      if (argv['max-iterations'] !== undefined) {
        console.error(
          '--max-iterations is now --max-sessions; the old name goes away in the next release',
        );
      }
      const exitCode = await runJustinLoop(process.cwd(), {
        blockedWaitMin: argv['blocked-wait-min'] ?? null,
        dryRun: argv['dry-run'],
        gatePollMin: argv['gate-poll-min'],
        handoffRetries: argv['handoff-retries'],
        handoffSettleMin: argv['handoff-settle-min'],
        keepFinalSession: argv['keep-final-session'],
        label: argv.label ?? null,
        maxSessions: argv['max-iterations'] ?? argv['max-sessions'],
        model: argv.model,
        noProgressAbort: argv['no-progress-abort'],
        onGateHit: argv['on-gate-hit'],
        permissionMode: argv['permission-mode'],
        pickup: argv.pickup,
        pollSec: argv['poll-sec'],
        // The command line is the ONLY place this is knowable: with a yargs
        // `default` on --prompt, an explicit `--prompt /loop-session` and no
        // flag at all produce identical argv (home-base-1r6d.26, D6).
        prompt: argv.prompt ?? LOOP_DEFAULTS.prompt,
        promptExplicit: argv.prompt !== undefined,
        sessionStopPct: argv['session-stop-pct'],
        stateDir: argv['state-dir'],
        stopPollSec: argv['stop-poll-sec'],
        timeoutMin: argv['timeout-min'],
        transcriptGraceMin: argv['transcript-grace-min'],
        // yargs boolean-negation: `--no-usage-gate` sets `usage-gate` false.
        // Declaring the option positively is load-bearing — an option literally
        // NAMED `no-usage-gate` would be negated into `usage-gate: false` while
        // `no-usage-gate` kept its own default, so passing the flag would
        // silently do nothing (measured on yargs 18).
        usageGate: argv['usage-gate'],
        usageRetries: argv['usage-retries'],
        weeklyStopPct: argv['weekly-stop-pct'],
      });
      process.exit(exitCode);
    },
  )
  .command(
    'prime',
    'Assemble + emit the critical-rules for the current project from the prompts repo (read-only, no network)',
    (y) =>
      y
        .option('format', {
          choices: ['markdown', 'hook'] as const,
          default: 'markdown',
          describe:
            'markdown = human-readable (default); hook = SessionStart additionalContext JSON envelope',
          type: 'string',
        })
        .option('full', {
          default: false,
          describe:
            'Print the complete rules (universal + all matching conditional). This is already the default; the flag is a stable, memorable command to hand to Claude ("run prime --full") when the hook injection was truncated.',
          type: 'boolean',
        })
        .option('partition', {
          choices: ['universal', 'conditional', 'full'] as const,
          default: 'full',
          describe:
            'Which slice of the rules to emit: universal (always-on) | conditional (project-type-gated) | full (both). Default full. --full forces full.',
          type: 'string',
        })
        .option('prompts-dir', {
          describe:
            'Override the prompts repo location (default: $JSDK_PROMPTS_DIR or ~/Dev/prompts)',
          type: 'string',
        })
        .option('force-update', {
          default: false,
          describe:
            'Force a fetch/pull of the managed prompts clone, bypassing the staleness gate',
          type: 'boolean',
        })
        .option('module', {
          array: true,
          describe:
            'Print only this rule module (repeatable: --module a --module b). Names are the module file names without .md, among those this project resolves; an unknown name exits 2 and lists the valid ones. session-start names this command for any module it left out to stay under the hook limit.',
          type: 'string',
        }),
    (argv) => {
      const exitCode = runPrime(process.cwd(), {
        forceUpdate: argv['force-update'],
        format: argv.format as 'markdown' | 'hook',
        modules: argv.module,
        partition: argv.full
          ? 'full'
          : (argv.partition as 'universal' | 'conditional' | 'full'),
        promptsDir: argv['prompts-dir'],
      });
      process.exit(exitCode);
    },
  )
  .command(
    'session-start',
    'SessionStart hook: the ONE command that runs at session start (epic home-base-dchjw D6, which retired the `prime` plugin). Remote (CLAUDE_CODE_REMOTE=true) hands off to setup-env. Locally it shows Justin the rules freshness, the repo-rules drift advice, the conditional rule modules that apply here and doctor --quiet, and arms `repo-state --hook` so the repo-state block reaches Claude on the FIRST PROMPT instead (home-base-39co9.4). Anything it does inject into Claude (rule text, in a repo without its own rules artifact, and the --help=summary text of each tool the repo lists in componentConfig["tool-summaries"]) is mirrored to Justin. Reads the hook payload on stdin; always exits 0 so a failure can never silently swallow the session start.',
    (y) =>
      y.option('user-level', {
        default: false,
        describe:
          'Run as the USER-LEVEL hook in ~/.claude/settings.json: print NOTHING and exit 0 when the project root carries justin-sdk.config.json (the project hook owns that repo), otherwise report the rules and arm the first-prompt repo-state hook. This is what keeps the repo state reaching UNENROLLED repos without two hooks ever both firing.',
        type: 'boolean',
      }),
    async (argv) => {
      process.exit(await runSessionStart({userLevel: argv['user-level']}));
    },
  )
  .command(
    'repo-state',
    'Print the repo-state block (this branch, and the other branches and worktrees with unmerged work). With --hook it is the UserPromptSubmit hook that injects that block on the FIRST prompt after each SessionStart (startup, resume, clear, compact), measured at that moment, and mirrors it to Justin; later prompts print nothing (home-base-39co9.4). Always exits 0.',
    (y) =>
      y
        .option('hook', {
          default: false,
          describe:
            'Run as the UserPromptSubmit hook: read the payload on stdin and inject the block only on the first prompt after a SessionStart.',
          type: 'boolean',
        })
        .option('user-level', {
          default: false,
          describe:
            'With --hook, run as the USER-LEVEL hook: print NOTHING when the project root carries justin-sdk.config.json (its project hook owns that repo).',
          type: 'boolean',
        }),
    (argv) => {
      process.exit(
        runRepoState({hook: argv.hook, userLevel: argv['user-level']}),
      );
    },
  )
  .command(
    ['skill', 'agent'],
    'Print the guide to justin-sdk: install/upgrade, how it runs, the component table and command list (both derived, so they cannot go stale)',
    (y) => y,
    () => {
      process.exit(runSkill());
    },
  )
  .command(
    'time-check',
    'UserPromptSubmit hook: stamp the wall-clock into the transcript after a long gap or on a new working day (reads stdin, prints nothing when not due)',
    (y) => y,
    () => {
      // Always exits 0: a failing UserPromptSubmit hook can block the prompt.
      process.exit(runTimeCheck({}));
    },
  )
  .command(
    'hook <event>',
    "The one settings.json hook entry per event in a dispatch-mode repo (hooks.dispatch in justin-sdk.config.json): reads the hook payload on stdin, resolves the repo's components from justin-sdk.config.json, runs every handler registered for <event> whose component the repo has (repo-state --hook, time-check, usage-check, thread capture / stop-check / nudge / guard), in parallel, and prints ONE merged hook output. A handler that fails or times out is named in the message and costs no other handler its output. A handler that exits 2 blocks, with its stderr. Events: UserPromptSubmit, PreToolUse, PostToolUse, PostToolBatch, Stop",
    (y) =>
      y
        .positional('event', {
          describe: 'The Claude Code hook event, e.g. UserPromptSubmit',
          type: 'string' as const,
        })
        .option('dry-run', {
          default: false,
          describe:
            'Print, as JSON, which handlers this event would run in this repo, and run none of them',
          type: 'boolean' as const,
        }),
    async (argv) => {
      // Normally answered by cli.ts's fast path before this tree loads; this
      // registration is what --help and the command list see.
      const {runHookCommand} = await import('./hook-dispatch');
      process.exit(
        await runHookCommand({
          dryRun: argv['dry-run'] === true,
          event: argv.event ?? '',
        }),
      );
    },
  )
  .command(
    'usage-check',
    "UserPromptSubmit + PostToolBatch hook: tell the session how many tokens of its OWN CONTEXT it has used (NOT subscription quota), as an FYI at preset token counts — by default every 100k tokens. When the payload carries an agent_id the number measured is the SUBAGENT's own, read from its own transcript, and componentConfig[\"usage-check\"].roles.player overrides the budget for it. The wind-down notice (the directive to finish the work in progress and hand off; its threshold is not a limit) is off until a wrapUpAt names a token count, read from the repo's justin-sdk.config.json and from the user file ($XDG_CONFIG_HOME/justin-sdk/config.json): the repo's number wins, a repo's 0 turns it off there, a repo's null or no key uses the user file's number, and no number anywhere means off. The user file never turns the hook on in a repo whose own file has no usage-check block. (Reads stdin, prints nothing when not due; a subagent whose transcript cannot be found prints UNKNOWN to stderr and measures nothing; a user file that cannot be read is named on stderr and ignored.)",
    (y) => y,
    () => {
      // Always exits 0: a failing UserPromptSubmit hook can block the prompt.
      process.exit(runUsageCheck());
    },
  )
  .command(
    'sync-rules',
    'Regenerate ~/.claude/rules/justin-sdk/critical-rules.md (the universal always-on rules Claude autoloads) from the managed prompts clone. Run AFTER pushing a prompts change. Idempotent; never reads ~/Dev/prompts. Works from any project.',
    (y) =>
      y
        .option('force', {
          default: false,
          describe: 'Rewrite even when the content hash is unchanged',
          type: 'boolean',
        })
        .option('quiet', {
          default: false,
          describe: 'Suppress non-error output',
          type: 'boolean',
        }),
    (argv) => {
      process.exit(runSyncRules({force: argv.force, quiet: argv.quiet}));
    },
  )
  .command(
    'rules-update',
    'Regenerate this repo’s COMMITTED rules artifact (.claude/rules/justin-sdk/critical-rules.md) from the managed prompts clone and commit it on the CURRENT branch. Commits nothing but that folder — dirt elsewhere is never staged. Refuses (without writing) on a detached HEAD, a merge/rebase/cherry-pick in progress, a repo not enrolled in critical-rules, or a prompts clone it could not refresh. No merge, no push, no branch switching.',
    (y) =>
      y
        .option('force', {
          default: false,
          describe:
            'Regenerate even when the content hash says the artifact is current (use when the file was edited by hand)',
          type: 'boolean',
        })
        .option('quiet', {
          default: false,
          describe: 'Suppress non-error output',
          type: 'boolean',
        }),
    (argv) => {
      process.exit(runRulesUpdate({force: argv.force, quiet: argv.quiet}));
    },
  )
  .command(
    'rules-diff',
    'What am I missing? Print a unified diff between this repo’s committed rules artifact (what this session loaded at launch) and the freshly assembled canonical content, so new guidance can be read and acted on without restarting. Read-only. Exit 0 = in sync (said explicitly), 1 = a diff was printed, 2 = could not check (never reported as in sync).',
    (y) => y,
    () => {
      process.exit(runRulesDiff());
    },
  )
  .command(
    'beads-rebuild-dryrun',
    'Pre-flight for migrating a beads workspace by deleting .beads/beads.db and rebuilding it from .beads/issues.jsonl: performs that destructive rebuild on a throwaway COPY of .beads/ and reports exactly what it would lose. The live workspace is only ever read. Exit 0 = compared, nothing would be lost (safe), 1 = content would be DESTROYED (not safe), 2 = the check could not run (never an all-clear).',
    (y) =>
      y
        .option('beads', {
          describe: 'The beads workspace to check (default: .beads)',
          type: 'string',
        })
        .option('br', {
          describe:
            'The `br` binary to rebuild WITH — i.e. the one that will perform the real migration (default: br from PATH). Pass a full path when `br` is a version-manager shim: the rebuild runs in a temp directory, where a shim may resolve to nothing.',
          type: 'string',
        })
        .option('keep', {
          default: false,
          describe:
            'Leave the temp working copy behind for inspection instead of removing it',
          type: 'boolean',
        }),
    (argv) => {
      process.exit(
        runBeadsRebuildDryRun({
          beadsDir: argv.beads,
          brBin: argv.br,
          keep: argv.keep,
        }),
      );
    },
  )
  .command(
    'migrate-to-prime',
    'One-time migration to justin-sdk prime: remove docs/prompts + AGENTS.md (safe/recoverable only) + standalone CLAUDE.md @-refs, and flag anything needing manual review. Idempotent; default no-commit. It no longer touches .claude/settings.json — the per-project SessionStart hook is the mechanism now that dchjw.8 (D6) retired the plugin, not a duplicate of it.',
    (y) =>
      y
        .option('commit', {
          default: false,
          describe:
            'Commit the migration at the end. Default off — inspect the diff and resolve flagged items first.',
          type: 'boolean',
        })
        .option('quiet', {
          default: false,
          describe: 'Suppress non-error output',
          type: 'boolean',
        }),
    (argv) => {
      const exitCode = runMigrateToPrime({
        commit: argv.commit,
        projectRoot: process.cwd(),
        quiet: argv.quiet,
      });
      process.exit(exitCode);
    },
  )
  .command(
    'setup-env',
    'Hydrate this checkout (worktree, clone, or primary): mise trust, init submodules, install deps, copy the .worktreeinclude files from the primary checkout, run setup-env:<LABEL> scripts. Remote (CLAUDE_CODE_REMOTE=true) additionally bootstraps mise + PATH and runs doctor --fix --yes. Report goes to stderr; stdout stays empty.',
    (y) =>
      y
        .option('target', {
          describe:
            'Directory to hydrate (default: cwd). Lets you run this from the primary checkout, where the SDK is already installed.',
          type: 'string',
        })
        .option('dry-run', {
          default: false,
          describe: 'Print what would happen and change nothing',
          type: 'boolean',
        }),
    async (argv) => {
      const exitCode = await runSetupEnv({
        dryRun: argv['dry-run'],
        target: argv.target,
      });
      process.exit(exitCode);
    },
  )
  .command(
    'sweep',
    'Fleet propagation: for every repo under --root with a justin-sdk.config.json, fetch the default branch’s upstream first (fast-forward when strictly behind and the primary is on it with no tracked changes, or only edits to .beads/issues.jsonl, which git keeps; diverged, unfetchable, or an upstream that changed that file too = COULD NOT SWEEP up front, nothing created), update the SDK in a fresh worktree named for this run (.claude/worktrees/sdk-sweep-<stamp>, branch worktree-sdk-sweep-<stamp>), gate on the repo’s own signal + doctor AS A RATCHET (each measured before and after the payload — only green→red fails, a repo that was already red proceeds with a loud note), then merge --ff-only into the default branch and push. Earlier runs’ leftovers never block: empty ones are removed, and ones holding commits are kept, with one line per repo and one inspect command on screen and each one listed in the run log. The run log ~/Dev/home-base/tmp/sdk-sweep/<stamp>.log is written from the start, one line per step, plus each red step’s output tail. Exit is non-zero when any repo failed, could not be swept, was merged but not pushed (recovery steps on its line), or was left merge-pending. Deterministic by contract (home-base-j2n7): failures get fixed in the SDK, never papered over here.',
    (y) =>
      y
        .option('dry-run', {
          default: false,
          describe: 'List discovered repos and planned actions; change nothing',
          type: 'boolean',
        })
        .option('repo', {
          array: true,
          describe:
            'Explicit repo path(s) — overrides discovery entirely (use for a single-repo run or for repos outside --root, e.g. a Dropbox-remote repo)',
          type: 'string',
        })
        .option('root', {
          describe: 'Discovery root (default ~/Dev)',
          type: 'string',
        })
        .option('component', {
          choices: [...COMPONENT_NAMES, INSTALL_PAYLOAD_OPTION],
          describe:
            'Which payload to sweep. A COMPONENT NAME scopes the run to that one component and leaves the SDK pin alone: no pin bump, no `update`, no other component re-applied — so a rules/config edit does not ship an SDK upgrade to the whole fleet, and repos not enrolled in it are skipped. `install` is the ENROLLMENT REFRESH: in every enrolled repo it ADOPTS installed-but-unlisted components into justin-sdk.config.json, deletes the dead `version`/`lastSynced`/`componentConfig["critical-rules"].modules` keys, bumps the SDK pin to this release (tag verified on the remote first), and runs `install` with REMOVALS DISABLED — a sweep never removes a component; that is a per-repo decision made with `remove`. Omit the option for the historical full sweep (pin bump + `update`). Same gates for all three. Unknown name refuses the whole run.',
          type: 'string',
        })
        .option('add', {
          choices: [...COMPONENT_NAMES],
          conflicts: 'component',
          describe:
            'Enrol the fleet in a NEW component: in every repo whose committed justin-sdk.config.json does not list it, run that repo’s OWN SDK by path (`node_modules/.bin/justin-sdk add <component>`, then `install`, removals disabled) through the same worktree, ratchet gates, merge and push, with the SDK pin untouched; repos that already list it, track core, do not meet its includeIf, or whose pin predates the component ("pin too old: <version>; run the install sweep first") are skipped, never failed. With --dry-run it prints that plan per repo and creates nothing.',
          type: 'string',
        }),
    async (argv) => {
      process.exit(
        await runSweep({
          add: argv.add,
          component: argv.component,
          dryRun: argv['dry-run'],
          repos: argv.repo,
          root: argv.root,
        }),
      );
    },
  )
  .command(
    'worktree-new <slug>',
    'Create a worktree the way Claude Code does — .claude/worktrees/<slug> on branch worktree-<slug> — then hydrate it. Prints exactly one stdout line, the absolute worktree path, for the `wt` shell function to cd into.',
    (y) =>
      y
        .positional('slug', {
          describe:
            'Names both the directory and the branch. [A-Za-z0-9._-] only — no slashes.',
          type: 'string',
        })
        .option('setup', {
          default: true,
          describe:
            'Hydrate after creating (default). Pass --no-setup to create only.',
          type: 'boolean',
        }),
    (argv) => {
      const result = worktreeNew({
        noSetup: !argv.setup,
        slug: argv.slug!,
      });
      process.exit(result.exitCode);
    },
  )
  .command(repoStatusCommand)
  .command(forensicsCommand)
  .command(threadCommand)
  .command(usageNowCommand)
  .command(worktreeSalvageCommand)
  .command(worktreeRetireCommand)
  .command(preCommitBeadsExportCommand)
  .command(preCommitTsCheckCommand)
  .command(signingGuardCommand)
  .command(fileAuditCommand)
  .command(quietCommand)
  .command(simAudioCommand)
  .command(toolCommand)
  .command(xcodeDerivedDataCommand)
  .demandCommand(1, 'Please specify a command')
  .strict()
  // The CLI reports its OWN failures (uxwc.5 F1). Without this, yargs' default
  // failure path writes a bare newline to STDOUT — which `worktree-new`'s and
  // `justin-loop handoff`'s stdout contracts cannot afford. See cli-failure.ts.
  .fail(reportCliFailure)
  .help()
  .parse();
