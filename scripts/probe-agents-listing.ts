#!/usr/bin/env bun
/**
 * What does the justin-loop runner's own `listAgents` make of this machine's
 * real `claude agents --json`? (home-base-1r6d.33.16, AC5 first half.)
 *
 * From Claude Code 2.1.283 on, the listing carries Justin's open INTERACTIVE
 * sessions as rows with no `id`. Before 33.16 the runner counted them as
 * malformed, and a malformed row blocks the proof that a predecessor is gone,
 * so no run could spawn session 2. This prints the runner's verdict on the live
 * listing, so a Claude Code update that changes the row shape again shows up
 * here before it shows up as a refused spawn.
 *
 * RUN IT WITH THE SANDBOX OFF. The Claude Code sandbox hides the interactive
 * rows entirely (measured 2026-10-17 and 2026-12-08), so a sandboxed run reports
 * a clean listing whatever the runner would do with the real one.
 *
 * READ-ONLY and free: it runs `claude agents --json` twice (once through the
 * runner's `listAgents` for the verdict, once raw for the per-kind breakdown)
 * and starts, stops or removes nothing. It is not spend-gated because it spends
 * nothing.
 */

import {describeChildFailure, runChild} from '../src/justin-loop/child';
import {
  AGENTS_TIMEOUT_MS,
  listAgents,
  resolveClaudeBin,
} from '../src/justin-loop/runner';

const HELP = `probe-agents-listing: the justin-loop runner's verdict on the real \`claude agents --json\`

Usage: bun run probe:agents-listing [--json]

Prints, from the runner's own listAgents: the rows it can use (with an id), the
id-less rows it skipped as interactive (never block a stop), and the id-less
rows it counts as malformed (block a stop). Then a per-kind breakdown of a
second, raw read. Read-only; spends nothing.

Run it with the Claude Code sandbox OFF: the sandbox hides interactive rows.

Exit codes: 0 the listing was read, 1 it could not be read, 2 bad arguments.

Options:
  --json   print one JSON object instead of text
  --help   print this and exit
`;

interface KindCount {
  kind: string;
  rows: number;
  withId: number;
  withoutId: number;
}

function kindBreakdown(parsed: unknown): KindCount[] | string {
  if (!Array.isArray(parsed)) return 'the raw read did not return an array';
  const byKind = new Map<string, KindCount>();
  for (const row of parsed as unknown[]) {
    const r =
      typeof row === 'object' && row != null
        ? (row as Record<string, unknown>)
        : {};
    const kind =
      typeof r.kind === 'string' ? r.kind : r.kind == null ? '(none)' : '(?)';
    const hasId = typeof r.id === 'string' && r.id.trim() !== '';
    const entry = byKind.get(kind) ?? {kind, rows: 0, withId: 0, withoutId: 0};
    entry.rows++;
    if (hasId) entry.withId++;
    else entry.withoutId++;
    byKind.set(kind, entry);
  }
  return [...byKind.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(HELP);
    return 0;
  }
  const unknown = args.filter((a) => a !== '--json');
  if (unknown.length > 0) {
    process.stderr.write(`unknown argument: ${unknown.join(' ')}\n\n${HELP}`);
    return 2;
  }
  const asJson = args.includes('--json');
  const cwd = process.cwd();

  const listing = await listAgents(cwd);

  const raw = await runChild(resolveClaudeBin(), ['agents', '--json'], {
    cwd,
    timeoutMs: AGENTS_TIMEOUT_MS,
  });
  const rawFailure = describeChildFailure('claude agents --json', raw);
  let kinds: KindCount[] | string;
  if (rawFailure != null) {
    kinds = rawFailure;
  } else {
    try {
      kinds = kindBreakdown(JSON.parse(raw.stdout));
    } catch (err) {
      kinds = `the raw read was unparseable: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const verdict = listing.ok
    ? {
        blockingMalformed: listing.malformed,
        ok: true as const,
        skippedInteractive: listing.skippedInteractive,
        totalRows:
          listing.rows.length + listing.malformed + listing.skippedInteractive,
        usableRows: listing.rows.length,
      }
    : {ok: false as const, reason: listing.reason};

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify({kinds, listAgents: verdict}, null, 2)}\n`,
    );
    return listing.ok ? 0 : 1;
  }

  const lines: string[] = ['listAgents (the runner):', ''];
  if (verdict.ok) {
    lines.push(
      `  total rows:            ${verdict.totalRows}`,
      `  usable rows (an id):   ${verdict.usableRows}`,
      `  skipped interactive:   ${verdict.skippedInteractive}`,
      `  blocking malformed:    ${verdict.blockingMalformed}`,
      '',
      verdict.blockingMalformed === 0
        ? '  verdict: nothing here blocks the proof that a session is gone'
        : `  verdict: ${verdict.blockingMalformed} row(s) BLOCK the proof that a session is gone`,
    );
  } else {
    lines.push(`  NOT READ: ${verdict.reason}`);
  }
  lines.push('', 'raw read, by kind (a second call, moments later):', '');
  if (typeof kinds === 'string') {
    lines.push(`  NOT READ: ${kinds}`);
  } else if (kinds.length === 0) {
    lines.push('  no rows');
  } else {
    for (const k of kinds) {
      lines.push(
        `  ${k.kind}:`,
        `    rows:        ${k.rows}`,
        `    with id:     ${k.withId}`,
        `    without id:  ${k.withoutId}`,
        '',
      );
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return listing.ok ? 0 : 1;
}

process.exit(await main());
