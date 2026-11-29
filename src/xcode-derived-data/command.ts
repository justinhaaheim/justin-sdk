/**
 * The `xcode-derived-data` yargs command (home-base-qxz04.30.1): `in-checkout`.
 *
 * Registered from cli-main.ts by reference. The handler `await import`s run.ts,
 * so nothing new lands on the eager path, and `--help` prints help and does
 * nothing else (yargs answers it before a handler runs).
 */

import type {Argv, CommandModule} from 'yargs';

import {helpHeader, helpWrapWidth} from '../sdk-identity';

const HEADER = helpHeader('justin-sdk', import.meta.dirname);
const WRAP = helpWrapWidth(HEADER, Math.min(80, process.stdout.columns ?? 80));

const NARRATIVE = `
Makes an app checkout keep Xcode's derived data inside the checkout, in
.xcode-derived-data beside ios/, so a worktree's build output goes when the
worktree goes and no copy is left in ~/Library/Developer/Xcode/DerivedData.

HOW  Writes four keys into the workspace's per-user settings file,
       ios/<App>.xcworkspace/xcuserdata/<you>.xcuserdatad/WorkspaceSettings.xcsettings.
       xcodebuild and Xcode both read it; any other key in the file is kept.
       \`expo run:ios\` has no option for this, which is why it is a file.

WHEN  After every prebuild and before the build: \`expo prebuild --clean\`
       deletes ios/ and this file with it. Running it again changes nothing.

ALSO  Add .xcode-derived-data/ to the repo's .gitignore.

NOT FOR  The Mac preview build (justin-sdk mac-build), which finds its app in
       ~/Library DerivedData. Do not call this in a mac-build worktree.

EXIT  0 written, already in place, or a dry run · 1 the file could not be
       read or written · 3 no ios/ folder or no workspace in it (run the
       prebuild first) · 4 several workspaces in ios/.`;

const inCheckoutCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(
        `${HEADER}\n\njustin-sdk xcode-derived-data in-checkout [--checkout <dir>] [--dry-run]\n${NARRATIVE}`,
      )
      .option('checkout', {
        describe: 'The checkout to change (default: the current directory)',
        type: 'string',
      })
      .option('dry-run', {
        default: false,
        describe: 'Print what would be written; write nothing',
        type: 'boolean',
      })
      .strict(),
  command: 'in-checkout',
  describe:
    'Send this checkout’s Xcode derived data to .xcode-derived-data beside ios/',
  handler: async (argv) => {
    const {describeOutcome, keepDerivedDataInCheckout} = await import('./run');
    const checkout =
      typeof argv.checkout === 'string' ? argv.checkout : process.cwd();
    const outcome = keepDerivedDataInCheckout(checkout, {
      dryRun: argv['dry-run'] === true,
    });
    const line = describeOutcome(outcome, checkout);
    if (outcome.kind === 'refused') console.error(line);
    else console.log(line);
    process.exitCode = outcome.exitCode;
  },
};

export const xcodeDerivedDataCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(
        `${HEADER}\n\njustin-sdk xcode-derived-data <command>\n${NARRATIVE}`,
      )
      .command(inCheckoutCommand)
      .demandCommand(1, 'Name a command: in-checkout')
      .strict(),
  command: 'xcode-derived-data',
  describe:
    'Keep an app checkout’s Xcode derived data inside the checkout (in-checkout)',
  handler: () => undefined,
};
