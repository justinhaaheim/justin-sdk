#!/usr/bin/env bun
/**
 * home-base-5igc3.87: does continue-request's chain-only read give what the
 * whole read gave, on this Mac's live state?
 *
 * For every unfinished chain head of the live load: the whole read is done
 * ONCE and `unitReadOf` run per head on it; the chain-only read
 * (`readSessionQuestions`) once per head. It compares
 *   (a) the members: the component the chain read loads must hold every
 *       member of the whole load's unit, and the fold over the chain load
 *       must give the same members;
 *   (b) the ChainRead: kind, reason, question bead ids, and each question's
 *       leftOnEarlierSession;
 * and counts (c) the questions held by sessions of two different components,
 * the one known way a chain-only load can list a question the whole read
 * placed in another unit.
 *
 * READ ONLY: it reads the sessions index, message logs, transcripts, beads
 * exports and git, as `thread inbox` does, and writes nothing anywhere: it
 * turns the inbox's transcript cache off for its own process
 * (`JUSTIN_THREADS_TRANSCRIPT_CACHE=off`). It prints counts, session ids and
 * bead ids, never question text.
 *
 *   bun run tmp:continue-read-compare [--json]
 */

import type {UnitSessionInput} from '../src/thread/blocking-units';
import type {BeadLabelsRead} from '../src/thread/chain-members';
import type {ChainRead} from '../src/thread/continue-request';

import {blockingUnits, questionStateOf} from '../src/thread/blocking-units';
import {
  chainComponent,
  chainSessionsPlan,
  indexedSessionBeads,
  readBeadLabels,
} from '../src/thread/chain-members';
import {
  readSessionQuestions,
  readUnitSessions,
  unitReadOf,
} from '../src/thread/continue-request';
import {readSessionIndex} from '../src/thread/session-index';
import {readExportIndex} from '../src/thread/session-tree';
import {TRANSCRIPT_CACHE_KNOB} from '../src/thread/transcript-cache';

const HELP = `continue-read-compare — the chain-only continue read against the whole read, live (home-base-5igc3.87)

  bun run tmp:continue-read-compare [--json]

Reads only; writes nothing. Prints counts, session ids and bead ids, never question text.`;

/** What (b) compares of one ChainRead. */
function shapeOf(read: ChainRead): {
  kind: string;
  questions: string[];
  reason: null | string;
} {
  return read.kind === 'read'
    ? {
        kind: 'read',
        questions: read.questions.map(
          (question) =>
            `${question.beadId}${question.leftOnEarlierSession === true ? ' (left on an earlier session)' : ''}`,
        ),
        reason: null,
      }
    : {kind: 'unreadable', questions: [], reason: read.reason};
}

function listedHolders(
  sessions: readonly UnitSessionInput[],
): Map<string, string[]> {
  const holders = new Map<string, string[]>();
  for (const session of sessions) {
    for (const question of session.model?.questions ?? []) {
      const state = questionStateOf(question);
      if (state !== 'open' && state !== 'archivedUnanswered') continue;
      const list = holders.get(question.id) ?? [];
      if (!list.includes(session.sessionId)) list.push(session.sessionId);
      holders.set(question.id, list);
    }
  }
  return holders;
}

async function main(): Promise<number> {
  if (process.argv.includes('--help')) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const json = process.argv.includes('--json');
  // Writes nothing: the inbox read otherwise writes and evicts its
  // transcript cache (transcript-cache.ts). Its answers are the same with the
  // cache off, by that module's construction; only slower.
  process.env[TRANSCRIPT_CACHE_KNOB] = 'off';
  const env = process.env;
  const now = new Date();
  const cwd = process.cwd();

  const wholeStart = performance.now();
  const whole = await readUnitSessions({cwd, env, now, sessionIds: null});
  const wholeMs = Math.round(performance.now() - wholeStart);
  if (whole.kind === 'failed') {
    process.stderr.write(`the whole read failed: ${whole.reason}\n`);
    return 1;
  }
  const units = blockingUnits({
    chainKeyOf: () => null,
    index: whole.index,
    sessions: whole.sessions,
  });

  // Every bead's component once, for (c).
  const index = readSessionIndex(env);
  const beads =
    index.kind === 'read' ? indexedSessionBeads(index.sessions) : [];
  const labelsOf = new Map<string, BeadLabelsRead>();
  for (const bead of beads) {
    labelsOf.set(
      bead.beadId,
      readBeadLabels({
        beadId: bead.beadId,
        beadsDirs: bead.beadsDirs,
        readIndex: readExportIndex,
      }),
    );
  }
  const links = beads.map((bead) => {
    const read = labelsOf.get(bead.beadId);
    return {
      beadId: bead.beadId,
      labels: read?.kind === 'read' ? read.labels : null,
    };
  });
  const componentOfSession = new Map<string, string>();
  for (const bead of beads) {
    const component = chainComponent({beads: links, start: bead.beadId});
    const key =
      component.kind === 'component'
        ? ([...component.beadIds].sort()[0] ?? bead.beadId)
        : `unknown:${bead.beadId}`;
    for (const sessionId of bead.sessionIds) {
      componentOfSession.set(sessionId, key);
    }
  }
  const twoComponents: {beadId: string; holders: string[]}[] = [];
  for (const [beadId, holders] of listedHolders(whole.sessions)) {
    const keys = new Set(
      holders.map(
        (sessionId) =>
          componentOfSession.get(sessionId.toLowerCase()) ??
          `session:${sessionId}`,
      ),
    );
    if (keys.size > 1) twoComponents.push({beadId, holders});
  }

  const memberProblems: string[] = [];
  const readDifferences: string[] = [];
  const fallbacks: string[] = [];
  let fallbacksOnTracked = 0;
  let fallbacksWithQuestions = 0;
  let membersEqual = 0;
  let componentLarger = 0;
  let readsEqual = 0;
  const heads: {
    chainMs: number;
    componentSessions: null | number;
    headSessionId: string;
    members: number;
    read: string;
  }[] = [];
  for (const unit of units.units) {
    const headId = unit.head.sessionId;
    const wholeRead = unitReadOf({
      index: whole.index,
      sessionId: headId,
      sessions: whole.sessions,
    });
    const plan = chainSessionsPlan({
      index,
      readLabels: (bead) =>
        labelsOf.get(bead.beadId) ?? {
          kind: 'unreadable',
          reason: `${bead.beadId} was not read`,
        },
      sessionId: headId,
    });
    const chainStart = performance.now();
    const chain = await readSessionQuestions({
      cwd,
      env,
      now,
      sessionId: headId,
    });
    const chainMs = Math.round(performance.now() - chainStart);
    heads.push({
      chainMs,
      componentSessions: plan.kind === 'chain' ? plan.sessionIds.length : null,
      headSessionId: headId,
      members: unit.memberSessionIds.length,
      read: chain.readWith?.read ?? 'unknown',
    });
    if (chain.readWith?.read !== 'chain') {
      // Whether a Submit could ever name this head: a session that holds no
      // question (an untracked one) has nothing to answer.
      const tracked =
        whole.sessions.find((entry) => entry.sessionId === headId)?.tracked ??
        null;
      const questions =
        wholeRead.kind === 'read' ? wholeRead.questions.length : null;
      if (tracked !== false) fallbacksOnTracked += 1;
      if (questions !== 0) fallbacksWithQuestions += 1;
      fallbacks.push(
        `${headId} (tracked ${String(tracked)}, ${questions ?? 'unknown'} questions): ${chain.readWith?.wholeBecause ?? 'no readWith'}`,
      );
    }

    // (a) The component holds every member; the chain load folds the same.
    if (plan.kind === 'chain') {
      const loaded = new Set(plan.sessionIds);
      const missing = unit.memberSessionIds.filter(
        (id) => !loaded.has(id.toLowerCase()),
      );
      if (missing.length > 0) {
        memberProblems.push(
          `${headId}: the component lacks member(s) ${missing.join(', ')}`,
        );
      } else if (loaded.size === unit.memberSessionIds.length) {
        membersEqual += 1;
      } else {
        componentLarger += 1;
      }
    }

    // (b) The ChainRead.
    const a = JSON.stringify(shapeOf(wholeRead));
    const b = JSON.stringify(shapeOf(chain));
    if (a === b) {
      readsEqual += 1;
    } else {
      const wholeShape = shapeOf(wholeRead);
      const chainShape = shapeOf(chain);
      const onlyWhole = wholeShape.questions.filter(
        (id) => !chainShape.questions.includes(id),
      );
      const onlyChain = chainShape.questions.filter(
        (id) => !wholeShape.questions.includes(id),
      );
      readDifferences.push(
        [
          `${headId} (${unit.head.sessionBeadId ?? 'no bead'}):`,
          `  kind: whole ${wholeShape.kind}, chain ${chainShape.kind}`,
          ...(wholeShape.reason === chainShape.reason
            ? []
            : [
                `  reason (whole): ${wholeShape.reason ?? 'none'}`,
                `  reason (chain): ${chainShape.reason ?? 'none'}`,
              ]),
          ...(onlyWhole.length > 0
            ? [`  only in the whole read: ${onlyWhole.join(', ')}`]
            : []),
          ...(onlyChain.length > 0
            ? [`  only in the chain read: ${onlyChain.join(', ')}`]
            : []),
          ...(onlyWhole.length === 0 && onlyChain.length === 0
            ? ['  same questions, different order']
            : []),
        ].join('\n'),
      );
    }
  }

  const summary = {
    chainReadMs: (() => {
      const ms = heads
        .filter((head) => head.read === 'chain')
        .map((head) => head.chainMs)
        .sort((a, b) => a - b);
      return {
        count: ms.length,
        max: ms.at(-1) ?? null,
        median: ms[Math.floor(ms.length / 2)] ?? null,
      };
    })(),
    heads: units.units.length,
    indexedSessionBeads: beads.length,
    members: {
      componentLacksAMember: memberProblems.length,
      componentLarger,
      equal: membersEqual,
    },
    readFallbacks: {
      onTrackedHeads: fallbacksOnTracked,
      total: fallbacks.length,
      withQuestions: fallbacksWithQuestions,
    },
    reads: {different: readDifferences.length, equal: readsEqual},
    sessionsInWholeLoad: whole.sessions.length,
    twoComponentQuestions: twoComponents.length,
    unreadableSessionBeads: [...labelsOf.values()].filter(
      (read) => read.kind === 'unreadable',
    ).length,
    wholeReadMs: wholeMs,
  };
  if (json) {
    process.stdout.write(
      `${JSON.stringify({fallbacks, heads, memberProblems, readDifferences, summary, twoComponents}, null, 2)}\n`,
    );
    return 0;
  }
  const lines = [
    'summary:',
    JSON.stringify(summary, null, 2),
    '',
    `member problems (${memberProblems.length}):`,
    ...memberProblems.map((line) => `  ${line}`),
    '',
    `ChainRead differences (${readDifferences.length}):`,
    ...readDifferences,
    '',
    `fallbacks to the whole read (${fallbacks.length}; those of untracked heads with no question are counted, not listed):`,
    ...fallbacks
      .filter((line) => !line.includes('(tracked false, 0 questions)'))
      .map((line) => `  ${line}`),
    '',
    `questions held by sessions of two components (${twoComponents.length}):`,
    ...twoComponents.map(
      (entry) => `  ${entry.beadId}: ${entry.holders.join(', ')}`,
    ),
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

process.exit(await main());
