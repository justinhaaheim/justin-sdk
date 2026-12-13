#!/usr/bin/env bun
/**
 * home-base-5igc3.87: how long continue-request's read takes on this Mac.
 *
 * Read-only for everything real: the sessions index, message logs,
 * transcripts, beads exports and git are only read. `members --out` writes
 * one file of session ids, at the path it is given. Like continue-request
 * itself, the inbox read keeps its regenerable transcript cache under the
 * XDG cache folder (transcript-cache.ts), so the timings are the real ones.
 * Spends no tokens, writes no request file, messages no session.
 *
 *   bun run tmp:continue-read-timing members --session <id> --out <file>
 *       The whole read once (days 3650), then the members of the unit the
 *       session heads (`blockingUnits`), written to <file> as JSON.
 *
 *   bun run tmp:continue-read-timing inbox --ids <file>
 *       Step 0: `readInbox` with `sessionIds` = those ids, twice in this
 *       process: the first run is cold (no memo), the second warm.
 *
 *   bun run tmp:continue-read-timing read --session <id> [--whole]
 *       `readSessionQuestions` for that session, twice in this process:
 *       the chain-only read, or with --whole the whole read it replaces.
 */

import {readFileSync, writeFileSync} from 'node:fs';

import {blockingUnits} from '../src/thread/blocking-units';
import {
  chainSessionsPlan,
  indexedSessionBeads,
  readBeadLabels,
} from '../src/thread/chain-members';
import {
  readSessionQuestions,
  unitSessionOfRow,
} from '../src/thread/continue-request';
import {readInbox} from '../src/thread/session-inbox';
import {readSessionIndex} from '../src/thread/session-index';
import {readExportIndex} from '../src/thread/session-tree';

const HELP = `continue-read-timing — time continue-request's read on this Mac (home-base-5igc3.87)

  bun run tmp:continue-read-timing members --session <id> --out <file>
  bun run tmp:continue-read-timing inbox --ids <file>
  bun run tmp:continue-read-timing read --session <id> [--whole]

Reads only; members writes the ids file it is given and nothing else.`;

function option(name: string): null | string {
  const at = process.argv.indexOf(name);
  return at === -1 ? null : (process.argv[at + 1] ?? null);
}

function required(name: string): string {
  const value = option(name);
  if (value == null || value === '') {
    process.stderr.write(`${name} is required\n\n${HELP}\n`);
    process.exit(2);
  }
  return value;
}

async function members(): Promise<number> {
  const sessionId = required('--session');
  const out = required('--out');
  const start = performance.now();
  const read = await readInbox({
    beforeRestart: null,
    chainNamer: null,
    cwd: process.cwd(),
    days: 3650,
    env: process.env,
    now: new Date(),
    repo: null,
  });
  const ms = performance.now() - start;
  if (read.kind === 'failed') {
    process.stderr.write(`the inbox could not be read: ${read.reason}\n`);
    return 1;
  }
  const units = blockingUnits({
    chainKeyOf: () => null,
    index: {
      corruptLines: read.read.corrupt.length,
      kind: 'read',
      missing: read.read.missing,
    },
    sessions: read.read.rows.map(unitSessionOfRow),
  });
  const unit = units.units.find(
    (candidate) =>
      candidate.head.sessionId.toLowerCase() === sessionId.toLowerCase(),
  );
  if (unit == null) {
    process.stderr.write(`session ${sessionId} heads no unit in the load\n`);
    return 1;
  }
  writeFileSync(out, `${JSON.stringify(unit.memberSessionIds)}\n`);
  process.stdout.write(
    `${JSON.stringify({members: unit.memberSessionIds.length, rows: read.read.rows.length, wholeReadMs: Math.round(ms)})}\n`,
  );
  return 0;
}

async function inbox(): Promise<number> {
  const ids = JSON.parse(readFileSync(required('--ids'), 'utf8')) as string[];
  const sessionIds = new Set(ids.map((id) => id.toLowerCase()));
  const runs: {ms: number; rows: number}[] = [];
  for (let run = 0; run < 2; run += 1) {
    const start = performance.now();
    const read = await readInbox({
      beforeRestart: null,
      chainNamer: null,
      cwd: process.cwd(),
      days: 3650,
      env: process.env,
      now: new Date(),
      repo: null,
      sessionIds,
    });
    const ms = performance.now() - start;
    if (read.kind === 'failed') {
      process.stderr.write(`the inbox could not be read: ${read.reason}\n`);
      return 1;
    }
    runs.push({ms: Math.round(ms), rows: read.read.rows.length});
  }
  process.stdout.write(
    `${JSON.stringify({cold: runs[0], ids: ids.length, warm: runs[1]})}\n`,
  );
  return 0;
}

async function questions(): Promise<number> {
  const sessionId = required('--session');
  const whole = process.argv.includes('--whole');
  const runs: Record<string, unknown>[] = [];
  for (let run = 0; run < 2; run += 1) {
    const start = performance.now();
    // --whole: an index reader that fails makes the plan read the whole inbox,
    // which is exactly the read before home-base-5igc3.87 (readInbox with no
    // sessionIds, then unitReadOf); no flag in the SDK is needed for it.
    const result = await readSessionQuestions({
      cwd: process.cwd(),
      env: process.env,
      now: new Date(),
      ...(whole
        ? {
            readers: {
              readIndex: () => ({
                error: 'asked for by --whole',
                kind: 'failed' as const,
                path: '(continue-read-timing)',
              }),
            },
          }
        : {}),
      sessionId,
    });
    const ms = Math.round(performance.now() - start);
    runs.push({
      kind: result.kind,
      ms,
      questions: result.kind === 'read' ? result.questions.length : null,
      read: result.readWith?.read ?? null,
      sessionsLoaded: result.readWith?.sessionsLoaded ?? null,
      wholeBecause: result.readWith?.wholeBecause ?? null,
    });
  }
  process.stdout.write(
    `${JSON.stringify({cold: runs[0], mode: whole ? 'whole' : 'chain', warm: runs[1]})}\n`,
  );
  return 0;
}

function plan(): number {
  const sessionId = required('--session');
  const start = performance.now();
  const index = readSessionIndex(process.env);
  const decided = chainSessionsPlan({
    index,
    readLabels: (bead) =>
      readBeadLabels({
        beadId: bead.beadId,
        beadsDirs: bead.beadsDirs,
        readIndex: readExportIndex,
      }),
    sessionId,
  });
  const ms = Math.round(performance.now() - start);
  const beads =
    index.kind === 'read' ? indexedSessionBeads(index.sessions) : [];
  const unreadable = beads.filter(
    (bead) =>
      readBeadLabels({
        beadId: bead.beadId,
        beadsDirs: bead.beadsDirs,
        readIndex: readExportIndex,
      }).kind === 'unreadable',
  );
  process.stdout.write(
    `${JSON.stringify({
      beads: beads.length,
      because: decided.kind === 'whole' ? decided.because : null,
      kind: decided.kind,
      ms,
      sessions: decided.kind === 'chain' ? decided.sessionIds.length : null,
      unreadable: unreadable.length,
    })}\n`,
  );
  return 0;
}

async function main(): Promise<number> {
  const [mode] = process.argv.slice(2);
  if (mode == null || process.argv.includes('--help')) {
    process.stdout.write(`${HELP}\n`);
    return mode == null && !process.argv.includes('--help') ? 2 : 0;
  }
  if (mode === 'members') return await members();
  if (mode === 'inbox') return await inbox();
  if (mode === 'read') return await questions();
  if (mode === 'plan') return plan();
  process.stderr.write(`unknown mode ${mode}\n\n${HELP}\n`);
  return 2;
}

process.exit(await main());
