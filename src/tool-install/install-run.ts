/**
 * `justin-sdk tool install`, `tool upgrade` and `tool rollback`: the handlers
 * and their report (home-base-5igc3.100.5). The engine is install.ts; every
 * dependency is injected, so tests run all three with XDG_DATA_HOME and
 * XDG_STATE_HOME under $TMPDIR. Only `realInstallCli` reads the real
 * environment.
 *
 * Output is written as it happens, synchronously: setup and check commands
 * share the terminal, so the progress lines must land in order with theirs.
 */

import {
  type Field,
  fieldLines,
  type OutputStyle,
  outputStyle,
  paint,
  sectionHeader,
  stepColumn,
} from '../cli-style';
import {writeStdoutSync} from '../write-stdout';
import {runGit} from './git';
import {
  exitCodeOf,
  type InstallDeps,
  installTool,
  makeTempDirReal,
  pidAlive,
  rollbackTool,
  runStepInherit,
  type ToolRunResult,
  upgradeAll,
  upgradeTool,
} from './install';

export interface InstallCli {
  deps: InstallDeps;
  style: OutputStyle;
  /** Written at once, in order with the progress lines. */
  write: (text: string) => void;
}

const DONE_WORDS = {
  install: 'installed',
  rollback: 'rolled back to',
  upgrade: 'upgraded to',
} as const;

function block(
  title: string,
  fields: Field[],
  style: OutputStyle,
  extra: string[] = [],
): string {
  const {color, width} = style;
  const lines = [
    `${' '.repeat(stepColumn(0))}${title}`,
    fieldLines(fields, {color, indent: stepColumn(1), width}),
  ];
  if (extra.length > 0) {
    lines.push(
      '',
      ...extra.flatMap((part) =>
        part.split('\n').map((line) => `${' '.repeat(stepColumn(2))}${line}`),
      ),
    );
  }
  return lines.join('\n');
}

/** A reason's first paragraph as a field; any later ones (a JSON block) verbatim. */
function reasonParts(reason: string): {first: string; rest: string[]} {
  const [first, ...rest] = reason.split('\n\n');
  return {first: first ?? reason, rest};
}

/** The report for one result, pure: tests render it with PLAIN_STYLE. */
export function renderResult(
  result: ToolRunResult,
  style: OutputStyle,
): string {
  const {color} = style;
  const name = paint(result.name ?? 'tool', ['bold'], color);
  switch (result.kind) {
    case 'done': {
      const fields: Field[] = [
        {label: 'current', value: result.currentDir},
        {
          label: 'previous',
          value:
            result.previousSha == null
              ? 'none'
              : `${result.previousSha.slice(0, 7)}, now in prev/`,
        },
        {label: 'roll back', value: `justin-sdk tool rollback ${result.name}`},
        {
          label: 'restart',
          value:
            'anything that runs it: a running server keeps the code it loaded',
        },
        ...result.warnings.map((warning) => ({
          label: 'warning',
          value: paint(warning, ['yellow'], color),
        })),
      ];
      return block(
        `✅ ${name}: ${DONE_WORDS[result.action]} ${result.sha.slice(0, 7)}`,
        fields,
        style,
      );
    }
    case 'noop':
      return block(
        `✅ ${name}: already at ${result.sha}; nothing to do`,
        result.warnings.map((warning) => ({
          label: 'warning',
          value: paint(warning, ['yellow'], color),
        })),
        style,
      );
    case 'planned': {
      if (result.refusal != null) {
        const {first, rest} = reasonParts(result.refusal);
        return block(
          `⛔ ${name}: the ${result.action} would be refused, and nothing would change`,
          [{label: 'why', value: first}],
          style,
          [...result.plan, ...rest],
        );
      }
      return block(
        `🔎 ${name}: what the ${result.action} would do`,
        [],
        style,
        result.plan,
      );
    }
    case 'refused': {
      const {first, rest} = reasonParts(result.reason);
      return block(
        `⛔ ${name}: refused; nothing was changed`,
        [{label: 'why', value: first}],
        style,
        rest,
      );
    }
    case 'failed':
      return block(
        `❌ ${name}: ${paint('failed', ['bold', 'red'], color)}`,
        [
          {label: 'why', value: result.reason},
          {
            label: 'current',
            value: result.currentUnchanged
              ? 'unchanged'
              : paint('CHANGED: see why', ['bold', 'red'], color),
          },
          {
            label: 'next',
            value:
              result.nextLeft == null
                ? 'none'
                : `left for inspection at ${result.nextLeft}`,
          },
        ],
        style,
      );
  }
}

function header(cli: InstallCli, title: string, dryRun: boolean): void {
  cli.write(
    `${sectionHeader(dryRun ? `${title} (dry run: nothing is changed)` : title, {color: cli.style.color, emoji: '📦'})}\n\n`,
  );
}

function report(cli: InstallCli, result: ToolRunResult): number {
  cli.write(`\n${renderResult(result, cli.style)}\n`);
  return exitCodeOf(result);
}

/** `tool install [--from <url or path>] [--dry-run]`. */
export function installWith(
  cli: InstallCli,
  options: {dryRun: boolean; from: string | null},
): number {
  header(cli, 'Tool install', options.dryRun);
  return report(cli, installTool(cli.deps, options));
}

/** `tool upgrade <name> | --all [--dry-run]`. 2 for bad arguments. */
export function upgradeWith(
  cli: InstallCli,
  options: {all: boolean; dryRun: boolean; name: string | null},
): number {
  if (options.all === (options.name != null)) {
    cli.write(
      'justin-sdk tool upgrade: name one install, or pass --all (not both).\n',
    );
    return 2;
  }
  header(cli, 'Tool upgrade', options.dryRun);
  if (options.name != null) {
    return report(
      cli,
      upgradeTool(cli.deps, options.name, {dryRun: options.dryRun}),
    );
  }
  const all = upgradeAll(cli.deps, {dryRun: options.dryRun}, (result) => {
    cli.write(`\n${renderResult(result, cli.style)}\n`);
  });
  if ('error' in all) {
    cli.write(`\n${all.error}\n`);
    return 1;
  }
  if (all.results.length === 0) cli.write('\nno installs found\n');
  return all.results.every((result) => exitCodeOf(result) === 0) ? 0 : 1;
}

/** `tool rollback <name> [--dry-run]`. */
export function rollbackWith(
  cli: InstallCli,
  options: {dryRun: boolean; name: string},
): number {
  header(cli, 'Tool rollback', options.dryRun);
  return report(
    cli,
    rollbackTool(cli.deps, options.name, {dryRun: options.dryRun}),
  );
}

// ─── the real environment ────────────────────────────────────────────────────

export function realInstallCli(): InstallCli {
  const style = outputStyle();
  return {
    deps: {
      cwd: process.cwd(),
      env: process.env,
      git: runGit,
      isAlive: pidAlive,
      makeTempDir: makeTempDirReal,
      now: () => new Date(),
      pid: process.pid,
      runStep: runStepInherit,
      say: (line) => {
        writeStdoutSync(
          `${' '.repeat(stepColumn(1))}${paint('▸', ['bold'], style.color)} ${line}\n`,
        );
      },
    },
    style,
    write: writeStdoutSync,
  };
}
