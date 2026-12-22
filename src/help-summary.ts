/**
 * `<tool> --help=summary`: what a tool is, when to reach for it and the one
 * command to start with, in a few lines (home-base-5igc3.115, D1 and D2).
 * session-start puts these texts into a new session's context
 * (tool-summaries.ts), so a tool answers it BEFORE yargs and before any
 * measurement.
 *
 * WHY EVERY `--help=<value>` IS ANSWERED HERE, not only `summary`: yargs reads
 * `--help=anything` as "help is false" and runs the command. Measured
 * 2026-12-21, before this existed: `repo-status --help=summary` ran the whole
 * ledger, 30 s in home-base, and exited 0. A help request must never perform
 * the action, so any other value is refused with exit 2.
 *
 * No imports: cli.ts loads this before the command tree.
 */

const HELP_VALUE_PREFIX = '--help=';

/** The one value `--help=<value>` takes. */
export const SUMMARY_HELP_FLAG = `${HELP_VALUE_PREFIX}summary`;

export interface HelpValueAnswer {
  exitCode: 0 | 2;
  stderr: string;
  stdout: string;
}

/**
 * The answer to `--help=<value>` anywhere among the options (before a `--`),
 * or null when argv has none and the tool should carry on.
 */
export function answerHelpValue(args: {
  argv: readonly string[];
  /** The tool's summary, without a final newline. */
  summary: string;
  /** How the refusal names the tool. */
  tool: string;
}): HelpValueAnswer | null {
  const end = args.argv.indexOf('--');
  const values = (end === -1 ? args.argv : args.argv.slice(0, end)).filter(
    (arg) => arg.startsWith(HELP_VALUE_PREFIX),
  );
  if (values.length === 0) return null;
  const unknown = values.find((arg) => arg !== SUMMARY_HELP_FLAG);
  return unknown == null
    ? {exitCode: 0, stderr: '', stdout: `${args.summary}\n`}
    : {
        exitCode: 2,
        stderr: `${args.tool}: ${unknown} is not a help page, and nothing was run. The one value is summary: ${args.tool} ${SUMMARY_HELP_FLAG}\n`,
        stdout: '',
      };
}
