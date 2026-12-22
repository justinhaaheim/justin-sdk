/**
 * `repo-status status` as it prints by default (home-base-5igc3.116 M1): READ
 * FIRST, then what the repo's sessions, questions, beads, device, pull
 * requests and checkouts say, then the branch ledger exactly as
 * `--ledger-only` prints it.
 *
 * Loaded with `await import` from repo-status.ts, which the CLI loads on every
 * command: this reaches zod (M8).
 */

import type {EnvLike} from '../../thread/paths';
import type {ReportOptions, RepoStatusReport} from '../report';

import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {
  type OutputStyle,
  paint,
  sectionHeader,
  spacedList,
} from '../../cli-style';
import {writeStdout} from '../../write-stdout';
import {callerForbidsWrites, parseBeadsAt} from './args';
import {fromPrompt, realReadFirst} from './from-prompt';
import {gather, type LedgerRead} from './gather';
import {factsHeader, renderReadFirstOnly, repoBlock} from './render';

const TOOL = 'repo-status';
/** What the printed commands start with. */
const COMMAND = 'bun run justin-sdk repo-status status';
const REPO_STATUS = join(import.meta.dir, '..', 'repo-status.ts');

/** What repo-status.ts does with a built report, for either half of the output. */
export interface LedgerPrinter {
  /** Lines for stderr beside the structured formats. */
  notes: (report: RepoStatusReport) => string[];
  /** The object `--json` and `--yaml` print for one repo. */
  object: (report: RepoStatusReport) => Promise<object>;
  options: (path: string) => ReportOptions;
  structured: (value: unknown) => string;
  text: (report: RepoStatusReport) => Promise<string>;
}

export interface FullStatusArgs {
  about: readonly string[];
  beadsAt: readonly string[];
  /** The environment as the caller gave it, before this tool changed it (M3b). */
  callerEnv: EnvLike;
  fetch: boolean;
  format: 'json' | 'ledger' | 'yaml';
  ledger: LedgerPrinter;
  readFirstOnly: boolean;
  /** Several repos were named: the structured formats print an array (M5). */
  repos: readonly {input: string; path: string}[];
  style: OutputStyle;
  version: string;
}

const NO_REPORT = 'not a git repository (or no baseline branch could be found)';

function ledgerFailure(ledger: LedgerRead | null): string | null {
  if (ledger == null) return 'it was not read';
  if (ledger.kind === 'failed') return ledger.reason;
  return ledger.report == null ? NO_REPORT : null;
}

export async function runFullStatus(args: FullStatusArgs): Promise<number> {
  const {ledger: printer, repos, style} = args;
  const beadsAt = parseBeadsAt(args.beadsAt, repos);
  if (!beadsAt.ok) {
    console.error(`${TOOL}: ${beadsAt.message}`);
    return 2;
  }
  const {ledgers, state} = await gather({
    about: args.about,
    beadsAt: beadsAt.value,
    env: args.callerEnv,
    fetch: !args.fetch
      ? 'noFetchFlag'
      : callerForbidsWrites(args.callerEnv)
        ? 'callerLocks'
        : 'run',
    ledger: args.readFirstOnly ? null : printer.options,
    repos,
  });
  const header = `${TOOL} ${args.version}`;
  if (args.readFirstOnly) {
    await writeStdout(renderReadFirstOnly(state, header, style, COMMAND));
    return 0;
  }

  const failures = ledgers.map(ledgerFailure);
  const reports = ledgers.map((l) => (l?.kind === 'ledger' ? l.report : null));
  if (args.format === 'ledger') {
    const blocks: string[] = [];
    for (const [i, repo] of state.repos.entries()) {
      const report = reports[i];
      blocks.push(
        spacedList([
          repoBlock(repo, state.about, style),
          sectionHeader('BRANCH LEDGER', {color: style.color, emoji: '🌳'}),
        ]),
        report == null
          ? `  ${paint(`Could not check: ${failures[i] ?? NO_REPORT}`, ['yellow'], style.color)}`
          : await printer.text(report),
      );
    }
    await writeStdout(
      `${spacedList([factsHeader(state, header, style), ...blocks])}\n`,
    );
  } else {
    const objects: object[] = [];
    for (const [i, repo] of state.repos.entries()) {
      const report = reports[i];
      const facts = {
        // First, so a reader of the JSON sees invented data named at once.
        fixtureData: state.fixtureData,
        ...repo,
        about: state.about,
        beadsAt: state.beadsAt.find((b) => b.path === repo.path)?.rev ?? null,
        generatedAt: state.generatedAt,
        ledgerFailure: failures[i] ?? null,
        // How the text output stacks an item; the JSON keeps its sentence.
        readFirst: repo.readFirst.map(({display: _display, ...item}) => item),
        version: state.version,
      };
      objects.push({
        facts,
        ...(report == null ? {} : await printer.object(report)),
      });
    }
    await writeStdout(
      `${printer.structured(objects.length === 1 ? objects[0] : objects)}\n`,
    );
    for (const report of reports) {
      if (report == null) continue;
      for (const note of printer.notes(report)) console.error(note);
    }
  }
  let exitCode = 0;
  for (const [i, failure] of failures.entries()) {
    if (failure != null) {
      console.error(
        repos.length === 1 ? failure : `${repos[i]?.input ?? ''}: ${failure}`,
      );
    }
    // The ledger is what `status` was always asked for: without its branches
    // the command did not do its work, whatever else it printed.
    if (reports[i]?.branches == null) exitCode = 1;
  }
  return exitCode;
}

/** `status --from-prompt`: the prompt on stdin, READ FIRST of the repos it names. */
export async function runFromPrompt(callerEnv: EnvLike): Promise<number> {
  const text = await fromPrompt({
    command: COMMAND,
    devRoot: join(homedir(), 'Dev'),
    env: callerEnv,
    prompt: readFileSync(0, 'utf8'),
    readFirst: async (repos, budgetMs) =>
      await realReadFirst(
        [
          process.execPath,
          REPO_STATUS,
          'status',
          ...repos,
          '--read-first-only',
        ],
        callerEnv,
        budgetMs,
      ),
    tool: TOOL,
  });
  if (text !== '') await writeStdout(`${text}\n`);
  return 0;
}
