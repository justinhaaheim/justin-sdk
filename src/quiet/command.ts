/**
 * The `quiet` yargs command group of justin-sdk (epic home-base-9uobg D3,
 * bead home-base-9uobg.2): only `hook`. The `quiet` CLI that switches quiet
 * mode on and off is home-base's own tool, not this one.
 *
 * Registered from cli-main.ts by reference. The handler `await import`s the
 * hook, so nothing new lands on the eager path. The hook itself normally never
 * reaches this file: cli.ts answers exactly `quiet hook` before the command
 * tree loads. `quiet hook --help` comes here and prints help, nothing else.
 */

import type {Argv, CommandModule} from 'yargs';

import {helpHeader, helpWrapWidth} from '../sdk-identity';

const HEADER = helpHeader('justin-sdk', import.meta.dirname);
const WRAP = helpWrapWidth(HEADER, Math.min(80, process.stdout.columns ?? 80));

const NARRATIVE = `
Tells a Claude Code session that quiet mode is on, so a paused command is not
mistaken for a hang, and afterwards which of its commands were paused. Quiet
mode itself (\`quiet on\`, \`quiet off\`) is home-base's \`quiet\` CLI; this hook
only reads its state.

WHEN  UserPromptSubmit and PostToolBatch, in every enrolled repo. Each message
       is given once per session (and once per subagent) per episode:
       quiet mode is on; it passed its time limit and is still on; it ended
       (within 6 hours, only to a session that was told or owned a paused
       command); its state file cannot be read.

READS  $XDG_STATE_HOME/quiet/state.json and paused.jsonl
       (~/.local/state/quiet/ by default; QUIET_STATE_DIR overrides), and
       writes its markers under sessions/ there. With no state file it prints
       nothing and loads nothing but the state reader.

OFF SWITCH  componentConfig.quiet.sessionNotice, default true.
       false in ~/.config/justin-sdk/config.json silences it on this Mac;
       false in a repo's justin-sdk.config.json silences it in that repo.
       The hook entry stays installed and does nothing while it is off.`;

const hookCommand: CommandModule = {
  builder: (y: Argv) =>
    y.wrap(WRAP).usage(`${HEADER}\n\n$0 quiet hook`).epilogue(NARRATIVE),
  command: 'hook',
  describe:
    "UserPromptSubmit and PostToolBatch hook: reads the payload on stdin and the quiet-mode state, and tells Claude, once per session per episode, that quiet mode is on, that it passed its time limit, that it ended and which of this session's commands were paused, or that its state file cannot be read. Prints nothing otherwise and never blocks; exits 1 (non-blocking) only when something failed.",
  handler: async () => {
    const {runQuietHook} = await import('./hook');
    process.exit(await runQuietHook());
  },
};

export const quietCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 quiet <command>`)
      .epilogue(NARRATIVE)
      .command(hookCommand)
      .demandCommand(1, 'Name a quiet command: hook.'),
  command: 'quiet',
  describe:
    "Quiet mode's session hook (home-base-9uobg): tells each Claude Code session while quiet mode is on, and afterwards which of its commands were paused.",
  handler: () => {
    // demandCommand prints the help when no subcommand is given.
  },
};
