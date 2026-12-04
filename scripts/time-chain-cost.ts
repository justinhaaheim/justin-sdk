#!/usr/bin/env bun
/**
 * home-base-6xvia.1 (D7): how long `readChainCost` takes for one session
 * bead, the whole read the status block's footer makes: the week, the
 * mid-week reset, the chain walk and every member's transcripts. Read-only.
 * Run from pkg/justin-sdk:
 * `bun run time:chain-cost <session bead id> [--runs N] [--fresh] [--running]`.
 */

import {spawnSync} from 'node:child_process';

import {readChainCost} from '../src/thread/chain-cost';

const HELP = `bun run time:chain-cost <session bead id> [--runs N] [--fresh] [--running]   (from pkg/justin-sdk)

Times readChainCost (src/thread/chain-cost.ts) for one session bead: the
week from live.json and samples.jsonl, the mid-week reset from samples.jsonl
and the statusline history, the chain walked from the bead, and each member
priced since the week began and since the reset. Runs it N times (default 5)
and prints each run's milliseconds, the median and the result.

  --fresh    each run in a new bun process, one call each, as every
             thread status run makes it (home-base-6xvia.3)
  --running  the bead is the session running the command
             (startIsRunningSession): the walk skips the reverse search
             from it when it carries no handoff mark (D7)

Read-only, apart from the per-member cache it fills. --help prints this and
does nothing else.`;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? Number.NaN)
    : ((sorted[middle - 1] ?? Number.NaN) + (sorted[middle] ?? Number.NaN)) / 2;
}

async function oneRun(beadId: string, running: boolean): Promise<string> {
  const started = performance.now();
  const read = await readChainCost({
    beadId,
    cwd: process.cwd(),
    env: process.env,
    startIsRunningSession: running,
  });
  const ms = performance.now() - started;
  const {sinceReset, week} = read;
  const weekText =
    week.kind === 'unknown'
      ? `week unknown: ${week.reason}`
      : `week ${week.kind} $${week.usd.toFixed(2)}, ${week.sessionsCounted} of ${week.sessionsInChain} sessions counted`;
  const resetText =
    sinceReset.kind === 'found'
      ? sinceReset.cost.kind === 'unknown'
        ? `since reset unknown: ${sinceReset.cost.reason}`
        : `since reset ${sinceReset.cost.kind} $${sinceReset.cost.usd.toFixed(2)}`
      : sinceReset.kind === 'none'
        ? 'no mid-week reset'
        : `reset could not be checked: ${sinceReset.reason}`;
  return `${ms.toFixed(1)} ms  (${weekText}; ${resetText})`;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const runsAt = args.indexOf('--runs');
  const runs = runsAt === -1 ? 5 : Number.parseInt(args[runsAt + 1] ?? '', 10);
  const beadId = args.find(
    (arg, index) =>
      !arg.startsWith('--') && (runsAt === -1 || index !== runsAt + 1),
  );
  if (beadId == null || !Number.isInteger(runs) || runs < 1) {
    console.error(`time-chain-cost: give a session bead id\n\n${HELP}`);
    return 2;
  }
  const running = args.includes('--running');
  const times: number[] = [];
  for (let run = 1; run <= runs; run += 1) {
    let line: string;
    if (args.includes('--fresh')) {
      const child = spawnSync(
        process.execPath,
        [
          import.meta.filename,
          beadId,
          '--runs',
          '1',
          ...(running ? ['--running'] : []),
        ],
        {encoding: 'utf8'},
      );
      const printed = /^run 1: (.*)$/mu.exec(child.stdout)?.[1];
      if (child.status !== 0 || printed == null) {
        console.error(
          `time-chain-cost: run ${run} failed (exit ${String(child.status)}): ${child.stderr}`,
        );
        return 1;
      }
      line = printed;
    } else {
      line = await oneRun(beadId, running);
    }
    times.push(Number.parseFloat(line));
    console.log(`run ${run}: ${line}`);
  }
  console.log(`median of ${runs}: ${median(times).toFixed(1)} ms`);
  return 0;
}

process.exit(await main());
