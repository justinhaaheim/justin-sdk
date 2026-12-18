/**
 * The `tool` yargs command group (home-base-5igc3.100): `list` and `fetch`
 * (run.ts), and `install`, `upgrade` and `rollback` (install-run.ts).
 *
 * Registered from cli-main.ts by reference, like sim-audio. Each handler
 * `await import`s run.ts, so nothing new lands on the eager path every other
 * command pays for, and `--help` prints help and does nothing else (yargs
 * answers it before a handler runs).
 */

import type {Argv, CommandModule} from 'yargs';

import {helpHeader, helpWrapWidth} from '../sdk-identity';

const HEADER = helpHeader('justin-sdk', import.meta.dirname);
const WRAP = helpWrapWidth(HEADER, Math.min(80, process.stdout.columns ?? 80));

const NARRATIVE = `
Tools installed as a git clone under the XDG data folder, the same way in
every project, and how far behind its remote each one is.

AN INSTALL  <data>/<name>/current/: a git clone holding .installed.json
       ({installedAt, sha}). <data> is $XDG_DATA_HOME, or ~/.local/share.
       The folders on disk are the list; there is no manifest. Any other
       folder there is not an install and is not listed. A current/ that is
       a clone without a readable .installed.json is listed as broken.

THE RECORD  $XDG_STATE_HOME/justin-sdk/tool-installs/<name>.json
       (~/.local/state/… by default), one per install, written by
       \`tool fetch\`: how far behind origin/<branch> HEAD is, when it was
       checked, and whether the clone has local changes.

COULD NOT CHECK  An install reads "could not check", never "up to date",
       when it has no record, its record cannot be read, the last fetch
       failed, the record is more than 3 hours old, or HEAD has moved since
       it was checked.

NEEDS  \`tool list\` reads files and runs read-only git. \`tool fetch\` reaches
       each remote and writes under ~/.local/state, so it needs the Claude
       Code sandbox OFF on the real folders.`;

const listCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 tool list [--json]`)
      .epilogue(NARRATIVE)
      .option('json', {
        default: false,
        describe: 'Print one JSON document instead of the readable report.',
        type: 'boolean',
      }),
  command: 'list',
  describe:
    'Every install with its remote, branch, commit, and behind N / up to date / could not check, with when it was checked. Read-only: no fetch, no network. Exits 1 only when the data folder cannot be read.',
  handler: async (argv) => {
    const {runList} = await import('./run');
    process.exit(await runList({json: argv.json === true}));
  },
};

const fetchCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 tool fetch <name> | --all`)
      .epilogue(NARRATIVE)
      .positional('name', {
        describe:
          'The install to fetch: the folder name under the data folder.',
        type: 'string',
      })
      .option('all', {
        default: false,
        describe: 'Fetch every install.',
        type: 'boolean',
      }),
  command: 'fetch [name]',
  describe:
    'git fetch in each install (/usr/bin/git, 60 s per attempt), then record how far behind origin/<branch> it is. Never changes the checkout. A failed fetch is tried again, 3 attempts in all, 10 s then 30 s apart; only the last attempt writes the record. Exits 0 when every fetch worked (behind is not a failure), 1 when any failed after its last attempt or an install is broken (its record says why), 2 for bad arguments.',
  handler: async (argv) => {
    const {runFetch} = await import('./run');
    process.exit(
      await runFetch({
        all: argv.all === true,
        name: typeof argv.name === 'string' ? argv.name : null,
      }),
    );
  },
};

const INSTALL_NARRATIVE = `
INSTALL, UPGRADE, ROLLBACK  Each run clones the branch into <data>/<name>/next/,
       writes next/.installed.json (listed in next/.git/info/exclude), runs the
       setup and check commands of that commit's own
       componentConfig["local-install"] block in justin-sdk.config.json, then
       swaps by rename: current/ -> prev/, next/ -> current/. It appends one
       line to <data>/<name>/installs.jsonl and rewrites the record.

SAFETY  <data>/<name>/ is also the tool's own data folder, so nothing there is
       created, changed or deleted but next/, prev/, swap/, current/,
       installs.jsonl and the lock .tool-install.lock. A folder is deleted only
       when it is a real folder holding .git; prev/ and swap/ must also hold no
       uncommitted change and no unpushed commit. A current/ that is not an
       install is refused. A failed setup or check leaves current/ unchanged and
       next/ in place for inspection. --dry-run changes nothing: it reads the
       remote with git ls-remote and fetches nothing.

NEEDS  The network and writes under ~/.local/share and ~/.local/state: the
       Claude Code sandbox OFF on the real folders. A check may wait on Touch ID.

EXIT   0 done, already up to date, or a dry run that would go ahead; 1 failed
       (or, with --all, any install failed or was refused); 2 refused (nothing
       changed) or bad arguments.`;

const dryRunOption = {
  default: false,
  describe:
    'Print what the run would do, and why it would refuse; change nothing (no fetch: the remote is read with git ls-remote).',
  type: 'boolean',
} as const;

const installCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(
        `${HEADER}\n\n$0 tool install [--from <git url or path>] [--dry-run]`,
      )
      .epilogue(`${INSTALL_NARRATIVE}\n${NARRATIVE}`)
      .option('from', {
        describe:
          "Install from this git URL or path instead of the dev repo you are in. The name and branch come from the block on the remote's default branch.",
        type: 'string',
      })
      .option('dry-run', dryRunOption),
  command: 'install',
  describe:
    'Install the tool whose dev repo you are in (the git toplevel of the current folder): fetch origin, refuse when the local branch has commits origin lacks (push first), then clone origin/<branch> into <data>/<name>/next/, run its setup and check, and swap it in as current/. A current/ that already holds an install of the same remote is upgraded; a different remote is refused. Name and branch come from the dev repo\'s componentConfig["local-install"] block; a repo without it is refused.',
  handler: async (argv) => {
    const {installWith, realInstallCli} = await import('./install-run');
    process.exit(
      installWith(realInstallCli(), {
        dryRun: argv['dry-run'] === true,
        from: typeof argv.from === 'string' ? argv.from : null,
      }),
    );
  },
};

const upgradeCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 tool upgrade <name> | --all [--dry-run]`)
      .epilogue(`${INSTALL_NARRATIVE}\n${NARRATIVE}`)
      .positional('name', {
        describe:
          'The install to upgrade: the folder name under the data folder.',
        type: 'string',
      })
      .option('all', {
        default: false,
        describe:
          'Upgrade every install in turn; go on after a failure, and exit 1 if any failed.',
        type: 'boolean',
      })
      .option('dry-run', dryRunOption),
  command: 'upgrade [name]',
  describe:
    "From any folder: fetch the install's own remote, refuse when current/ has uncommitted changes (besides .installed.json) or commits its remote lacks, do nothing when it is already at origin/<branch>, and otherwise clone, set up, check and swap the new commit in.",
  handler: async (argv) => {
    const {realInstallCli, upgradeWith} = await import('./install-run');
    process.exit(
      upgradeWith(realInstallCli(), {
        all: argv.all === true,
        dryRun: argv['dry-run'] === true,
        name: typeof argv.name === 'string' ? argv.name : null,
      }),
    );
  },
};

const rollbackCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 tool rollback <name> [--dry-run]`)
      .epilogue(`${INSTALL_NARRATIVE}\n${NARRATIVE}`)
      .positional('name', {
        describe: 'The install to roll back.',
        type: 'string',
      })
      .option('dry-run', dryRunOption),
  command: 'rollback <name>',
  describe:
    'Swap prev/ and current/ through swap/, log it, then fetch the install and rewrite its record. Run it again to go back.',
  handler: async (argv) => {
    const {realInstallCli, rollbackWith} = await import('./install-run');
    process.exit(
      rollbackWith(realInstallCli(), {
        dryRun: argv['dry-run'] === true,
        name: String(argv.name),
      }),
    );
  },
};

export const toolCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 tool <command>`)
      .epilogue(`${INSTALL_NARRATIVE}\n${NARRATIVE}`)
      .command(listCommand)
      .command(fetchCommand)
      .command(installCommand)
      .command(upgradeCommand)
      .command(rollbackCommand)
      .demandCommand(
        1,
        'Name a tool command: list, fetch, install, upgrade or rollback.',
      ),
  command: 'tool',
  describe:
    'Tool installs under ~/.local/share (home-base-5igc3.100): install, upgrade and roll back a tool as a git clone, list them, and fetch each one to record how far behind its remote it is.',
  handler: () => {
    // demandCommand prints the help when no subcommand is given.
  },
};
