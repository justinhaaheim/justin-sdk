/**
 * The `worktree-retire` yargs command group (home-base-rub4v.1.1).
 *
 * Registered from cli-main.ts by reference, like worktree-salvage. Nothing
 * heavy is imported at the top: each handler `await import`s its module, so
 * the per-prompt hooks never pay for zod, git or lsof code.
 */

import type {Argv, CommandModule} from 'yargs';

import {helpHeader, helpWrapWidth} from '../sdk-identity';

/** The help-contract header (home-base CLAUDE.md): version and the running code's dir. */
const HEADER = helpHeader('justin-sdk', import.meta.dirname);
const WRAP = helpWrapWidth(HEADER, Math.min(80, process.stdout.columns ?? 80));

const TOP_NARRATIVE = `
Retires finished worktrees: their work is safe elsewhere, nothing is lost.

  worktree-retire finish <path…>     its work is done: check, save, remove it
                                     and record how to bring it back
  worktree-retire finish --plan <f>  the same for a whole plan, oldest first
  worktree-retire sweep              every repo in ~/Dev, only what is idle
  worktree-retire log                what went, and how to bring each one back

  worktree-retire plan <path…>       READ-ONLY: records the evidence and a
  worktree-retire plan --candidates  verdict per worktree, writes the plan file
  worktree-retire plan --every-repo  the same for every repo in ~/Dev
  worktree-retire plan … --report <file.html>  and one page to decide on
  worktree-retire run <plan file>    YOU run this, in a terminal: finish for
                                     every eligible worktree of a plan

finish and sweep are SWITCHED OFF until the USER config says otherwise:
{"componentConfig": {"worktree-retire": {"remove": true, "sweep": true}}}
(~/.config/justin-sdk/config.json; a repo's own config cannot turn them on).
Off, they make every check, print what they would do and write nothing but the
keep verdicts they are given. The switch does not cover run: there, the count
you type is your consent.

THE ARCHIVE. Before a worktree goes, its tmp/ folders, and each ignored path that
somebody accepted as junk, are cloned to
~/Dev/data/worktree-salvage/<repo>/<worktree>/<stamp>/ and compared. INDEX.html there
lists all of it. When that cannot be done, the worktree stays. Local only, and never
deleted by this command. "archiveTmp": false beside the switches turns it off,
"archive" names another folder on the same volume.

VERDICTS
  eligible   nothing would be lost. A "first" line names a step that comes
             before the removal: the patch of a bun.lock to keep, commits only
             its reflog names, a dead session's lock
  held       at least one check found something, or could not run

CHECKS, each one a hold when it finds something or cannot run:
  C1  a linked worktree of this repo, not one this command runs from
  C2  every commit is in main, by itself or by its content, or on the remote,
      which is asked now (repo-status branch <name> --safe)
  C3  its branch names its HEAD
  C4  no rebase, merge, bisect or unknown file in git's private folder for it
  C5  no edit that git status hides
  C6  no uncommitted or untracked file, but a bun.lock that only bun install
      rewrote
  C7  no other repository or worktree inside. A worktree inside it goes first,
      by its own checks: no key accepts it, and what keeps it keeps both
  C8  submodules clean and pushed, old ones included. Nothing is copied or
      archived out of one, so a file git ignores in it holds the worktree, but
      not one that can be made again or is the same in the main checkout's
  C9  each ignored path is in a tmp/ of a worktree Claude Code made (its files
      are listed, what looks like yours is noted), rebuildable by the evidence
      beside it, the same as in the main checkout, declared in your user
      config, or beads. A built app, an archive or debug symbols hold. So does a
      file that can hold keys (.env, .env.*, *.pem, *.key, *.p12, *.pfx, id_rsa*,
      id_ed25519*) in what would be archived: it is never copied. Not .env.example
      or .env.sample, nor one that is the same in the main checkout.
  C10 every folder and file in it can be deleted
  C11 no process has its cwd or an open file inside (lsof)
  C12 no live Claude session or agent, by its registry and its lock
  C13 no launch agent, config, hook or link outside points into it. Not read:
      files that those files load, and links from other repos
  C14 idle for 3 days, and C15 no open request or question (plan --idle only)
  C16 commits only git's private folder for it names: named, and no hold
  C17 no open bead, of the repo or of home-base, names it and also a folder of
      it that git ignores, by the folder's name alone. In tmp/ and in what your
      config calls generated, every folder at any depth counts. It is not on the
      user config's keep list, and no keep or merge verdict was given for it

An ACCEPT KEY is a hash of exactly what a hold found, so it stops working when
that changes. C6, C7, C9, C17 and a patch lint-staged set aside have one. The
plan file has the change itself for C6: the patch, each new file with its size,
and which changed files are already in main's history word for word.

NEVER deletes or renames a branch. Claude Code transcripts are left in place.

In a Claude Code session, run with the sandbox OFF: lsof and ps read every
process, and the plan is written under ~/.local/state.

FOR TESTS AND HAND RUNS: JUSTIN_SDK_WORKTREE_RETIRE_ONLY_UNDER=<dir> makes
every command refuse a repo outside <dir>.`;

const PLAN_NARRATIVE = `
WRITES       $XDG_STATE_HOME/worktree-retire/plans/<repo>-<stamp>.json
             (default ~/.local/state/…), and git cherry's answers in the
             shared cache. Nothing in any repo is written: every git read
             uses --no-optional-locks. It asks a repo's remote (git ls-remote)
             only when a branch is not in main.

RECORDS per worktree: path, branch, HEAD, its commits, each hold with its
             check, what must be saved first, ignored paths by class, reflog
             commits, submodules, the beads files (sha256 for the DB files),
             and its Claude Code project folder with its file count.

--report <file.html>  one page for the person who decides: what would go, what
             stays and why, what is archived first, what is lost. It is written only there,
             loads nothing, and names private files: keep it on this Mac. It
             reads sizes and tmp/ pictures from disk, which takes about a minute.
--verdicts <file>  (see finish --help) adds the judgement on each worktree that
             a check holds. "junk" lists it under "go only if you agree"; one
             whose files changed since is shown as out of date. The page stores
             no verdict: a keep on it holds nothing until finish is given it.
             worktree-retire plan --every-repo --idle --report ~/list.html
             worktree-retire plan --from <plan file> --report ~/list.html

EXIT  0 the plan was written (whatever it found), and the page; 1 the repo could
      not be read, or one of them not written; 2 a wrong call, or the interlock
      refused.`;

const RUN_NARRATIVE = `
REFUSES (exit 2, nothing removed) without a terminal, on a plan file that
      does not parse or was made by an older version, or when the count you type is not the count shown.

THEN each eligible worktree goes through the same steps as finish (see
worktree-retire finish --help), compared with the plan first: any difference
leaves it alone. It accepts no hold. It stops where finish does.

The remove switch does NOT cover run: it removes also while finish and sweep are
switched off, because the count you type is your consent.

RUN IT WITH THE CLAUDE CODE SANDBOX OFF. A sandboxed git worktree remove
deleted 37 tracked files and then failed on the write-protected
.claude/settings.json (JOURNAL 2026-10-29). Claude never runs this.

EXIT  0 every eligible worktree removed; 1 any skipped or failed; 2 refused.`;

const FINISH_NARRATIVE = `
FOR ONE WORKTREE, in order:
  1. takes the repo's run lock; a second finish in the same repo refuses
  2. makes every check; one that finds something, or cannot run, leaves it
  3. saves, and verifies each copy: its beads files to
     $XDG_DATA_HOME/beads-backups/<repo>/<stamp>-retire/<name>/, refs under
     refs/retired-worktrees/ that keep every commit only git's private folder for
     it names (what a fetch wrote there counts when no remote-tracking branch has
     it), and an accepted uncommitted change into the record's folder (20 MB at most).
     Then the archive: tmp/ and every accepted ignored path, as clones, each read
     back. The same bytes in an earlier archive of this worktree are not cloned again
  4. writes the record: what was read, what is saved, every file that is not,
     and the commands that bring it back
  5. makes every check again, and compares each copy with its source again, the
     archive both ways: a file more or fewer on either side leaves the worktree
  6. git worktree remove. --force only for a bun.lock that only bun install
     rewrote, an accepted change that still equals its copy, or submodules it
     just verified. The branch is always kept.
  7. completes the record

THE ARCHIVE is <archive>/<repo>/<worktree>/<stamp>/, with files/, README.txt and
SHA256SUMS; <archive> is ~/Dev/data/worktree-salvage unless the user config names
another one. It is made of clones, so it takes no space until the worktree is gone.
macOS only, on the volume of the worktree, with 1 GB free; else the worktree stays. A
copy that failed half-way stays as <stamp>.partial, and nothing there is ever
deleted. NOT archived: what can be made again, what your config calls generated, and
files that can hold keys, which go for good once accepted and are named in the
record. With "archiveTmp": false in the user config tmp/ goes for good too.
--dry-run says where each worktree's files would go, or where they are already.

WHEN SOMETHING BREAKS before the removal has started (a copy that fails, a repo
that cannot be read), that worktree is left alone with its reason and the run goes
on. Three of those with no removal between them stop the run: then it may be the
disk. A removal that fails after it started stops the run at once, and what is left
on disk is named.

--plan <file> --limit N, the same call again and again, is how a backlog goes. N
counts REMOVALS, so one that is left alone never blocks the ones after it. What an
earlier call removed is only counted ("Already removed: 214"). One that somebody
brought back since is named and left alone: only a new plan can take it again.

--accept <repo>/<name>=<key>  accept that worktree's holds. C6: only after you
     looked at the change and judged it junk. C7, C9 and C17: only on Justin's
     word. The key is in the plan, and stops working when anything changes.
--verdicts <file.json>  [{"worktree": "<repo>/<name>", "key": "…", "verdict":
     "junk" | "merge" | "keep", "why": "…"}]: accepts the keys marked junk;
     merge and keep hold their worktree, and one that it lies inside. Every name
     in it must be, to the letter, a worktree of the plan, one of the paths given,
     or one that was removed before (with --plan: after the plan was made); else
     nothing is done. When two worktrees have
     the name, both stay.
     Each merge and keep is STORED ($XDG_STATE_HOME/worktree-retire/keeps.jsonl),
     also while switched off, and holds against every later finish, run and sweep.
     The page of plan --report stores none. worktree-retire log lists them.
--forget-keep <repo>/<name>  take a stored one off, and do nothing else. Only on
     the word of whoever gave it.

From inside the worktree it refuses: in Claude Code, ExitWorktree (action:
keep) first, then finish from the main checkout. Sandbox OFF.

EXIT  0 every worktree it tried was removed (switched off: would be), or nothing
      is left to do; 1 one was not; 2 refused: a wrong call, or the test interlock.`;

const SWEEP_NARRATIVE = `
Every linked worktree of every repo in ~/Dev, oldest first, through the same
steps as finish, but only one that nobody worked in for 3 days (C14) and whose
sessions have no open request or question (C15). It accepts no hold.

Needs BOTH remove and sweep true in the user config; else it prints what it
would remove and writes nothing.

--scheduled is what home-base's daily job worktree-sweep passes. Switched off, it
says so at once and reads no repo; a user config it cannot read is a failure. It
removes at most 40 a run, so that the job ends well inside its time limit.

One that breaks before its removal is left alone, as in finish.

EXIT  0 every repo was read and nothing failed, or it is switched off; 1
      anything else.`;

/** A thrown refusal (the interlock) as one line and exit 2, not a stack trace. */
async function refusing(command: () => Promise<number>): Promise<number> {
  try {
    return await command();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }
}

export const worktreeRetireCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 worktree-retire <command> [options]`)
      .epilogue(TOP_NARRATIVE)
      .command(
        'plan [paths..]',
        'READ-ONLY: record each worktree’s evidence and verdict, and write the plan file',
        (yy) =>
          yy
            .wrap(WRAP)
            .usage(
              `${HEADER}\n\n$0 worktree-retire plan [paths..] [--candidates | --every-repo] [--idle] [--json] [--repo <path>] [--report <file.html> [--from <plan file>] [--verdicts <file>]]`,
            )
            .epilogue(PLAN_NARRATIVE)
            .positional('paths', {
              array: true,
              describe: 'Linked worktrees to check',
              type: 'string' as const,
            })
            .option('candidates', {
              default: false,
              describe: 'Check every linked worktree of the repo',
              type: 'boolean' as const,
            })
            .option('every-repo', {
              default: false,
              describe: 'Check every linked worktree of every repo in ~/Dev',
              type: 'boolean' as const,
            })
            .option('from', {
              describe:
                'With --report: render this plan file, make no new plan',
              type: 'string' as const,
            })
            .option('idle', {
              default: false,
              describe:
                'Also hold what was worked in less than 3 days ago (C14), or has open requests (C15)',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print the plan as JSON',
              type: 'boolean' as const,
            })
            .option('repo', {
              describe: 'The repo (any checkout of it); default: the cwd’s',
              type: 'string' as const,
            })
            .option('report', {
              describe: 'Also write the plan as one HTML page, to decide on',
              type: 'string' as const,
            })
            .option('verdicts', {
              describe:
                'With --report: a JSON file with a verdict per worktree',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runPlanCommand} = await import('./plan');
          const {processIo} = await import('../worktree-salvage/save');
          process.exit(
            await refusing(() =>
              runPlanCommand(
                {
                  candidates: argv.candidates,
                  everyRepo: argv.everyRepo,
                  from: argv.from ?? null,
                  idle: argv.idle,
                  json: argv.json,
                  paths: (argv.paths ?? []).map(String),
                  repo: argv.repo ?? null,
                  reportFile: argv.report ?? null,
                  verdictsFile: argv.verdicts ?? null,
                },
                processIo(),
              ),
            ),
          );
        },
      )
      .command(
        'run <planFile>',
        'Justin only, in a terminal, sandbox off: re-check, keep the beads, remove',
        (yy) =>
          yy
            .wrap(WRAP)
            .usage(`${HEADER}\n\n$0 worktree-retire run <planFile>`)
            .epilogue(RUN_NARRATIVE)
            .positional('planFile', {
              describe: 'A plan written by worktree-retire plan',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runRunCommand} = await import('./run');
          process.exit(
            await refusing(() =>
              runRunCommand({planFile: argv.planFile ?? ''}),
            ),
          );
        },
      )
      .command(
        'finish [paths..]',
        'The work in it is done: check, save, remove, and record how to bring it back',
        (yy) =>
          yy
            .wrap(WRAP)
            .usage(
              `${HEADER}\n\n$0 worktree-retire finish <paths..> | --plan <file> | --forget-keep <repo>/<name> [--limit N] [--accept <repo>/<name>=<key>]… [--verdicts <file>] [--dry-run]`,
            )
            .epilogue(FINISH_NARRATIVE)
            .positional('paths', {
              array: true,
              describe: 'Linked worktrees whose work is done',
              type: 'string' as const,
            })
            .option('accept', {
              array: true,
              describe: 'Accept the holds of one worktree by their key',
              type: 'string' as const,
            })
            .option('dry-run', {
              default: false,
              describe: 'Print what would happen; write nothing',
              type: 'boolean' as const,
            })
            .option('forget-keep', {
              describe: 'Take the stored keep verdict of <repo>/<name> off',
              type: 'string' as const,
            })
            .option('limit', {
              describe:
                'With --plan: remove at most this many, oldest first. One left alone does not count',
              type: 'number' as const,
            })
            .option('plan', {
              describe: 'A plan written by worktree-retire plan',
              type: 'string' as const,
            })
            .option('verdicts', {
              describe: 'A JSON file with a verdict per worktree',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runFinishCommand} = await import('./finish');
          const {processIo} = await import('../worktree-salvage/save');
          process.exit(
            await refusing(() =>
              runFinishCommand(
                {
                  accept: (argv.accept ?? []).map(String),
                  dryRun: argv.dryRun,
                  forgetKeep: argv.forgetKeep ?? null,
                  limit: argv.limit ?? null,
                  paths: (argv.paths ?? []).map(String),
                  planFile: argv.plan ?? null,
                  verdictsFile: argv.verdicts ?? null,
                },
                processIo(),
              ),
            ),
          );
        },
      )
      .command(
        'sweep',
        'Finish every worktree in ~/Dev that is done and idle for 3 days',
        (yy) =>
          yy
            .wrap(WRAP)
            .usage(
              `${HEADER}\n\n$0 worktree-retire sweep [--dry-run] [--scheduled]`,
            )
            .epilogue(SWEEP_NARRATIVE)
            .option('dry-run', {
              default: false,
              describe: 'Print what would happen; write nothing',
              type: 'boolean' as const,
            })
            .option('scheduled', {
              default: false,
              describe: 'The daily job: quiet when switched off, 40 at most',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runSweepCommand} = await import('./finish');
          const {processIo} = await import('../worktree-salvage/save');
          process.exit(
            await refusing(() =>
              runSweepCommand(
                {dryRun: argv.dryRun, scheduled: argv.scheduled},
                processIo(),
              ),
            ),
          );
        },
      )
      .command(
        'log [name]',
        'READ-ONLY: what was removed, what was saved, and how to bring it back',
        (yy) =>
          yy
            .wrap(WRAP)
            .usage(`${HEADER}\n\n$0 worktree-retire log [name] [--json]`)
            .positional('name', {
              describe: 'Only worktrees whose name holds this text',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe: 'One JSON record per line',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runLogCommand} = await import('./finish');
          const {processIo} = await import('../worktree-salvage/save');
          process.exit(
            await refusing(() =>
              runLogCommand(
                {json: argv.json, name: argv.name ?? null},
                processIo(),
              ),
            ),
          );
        },
      )
      .demandCommand(1, 'Please specify a worktree-retire subcommand'),
  command: 'worktree-retire',
  describe:
    'Finish worktrees whose work is done: check, save, remove, and record how to bring each one back',
  handler: () => {
    // Subcommands do the work; demandCommand prints help for a bare call.
  },
};
