/**
 * `thread chain priority <bead> <0-4|none> [--dry-run] [--json]`
 * (home-base-qzftf.44.1, P2 of home-base-qzftf.44): sets, replaces or clears a
 * session chain's priority, the label `chain-priority:<0-4>` on the chain's
 * ROOT session bead (chain-priority.ts). `<bead>` is the root or any later
 * session bead of the chain; `chainRootOf` (handoff-number.ts) walks it back
 * to the root, so the label lands on the bead whose id triage prints as the
 * chain key, whichever member was named.
 *
 * One br write: every older `chain-priority:` label is removed and the new one
 * added in the same `br update`. Every bead is read before it, and `--dry-run`
 * does every read and writes nothing.
 *
 * Exit 0 written, nothing to change, or a clean dry run · 1 the bead or its
 * root cannot be found or read, is not a session bead, or br failed · 2 bad
 * input (a missing argument, a priority outside 0 to 4 that is not `none`),
 * before anything is read.
 */

import type {ChainRoot} from './handoff-number';
import type {EnvLike} from './paths';

import {
  brFailureMayHaveWritten,
  brUpdate,
  describeBrFailed,
  findBeadsWorkspace,
} from '../beads/br';
import {writeStdout} from '../write-stdout';
import {
  type ChainPriority,
  chainPriorityLabel,
  chainPriorityLabelsOf,
  parseChainPriorityArgument,
  readChainPriority,
} from './chain-priority';
import {crossStoreWrite, crossStoreWriter} from './cross-store';
import {realChainReaders} from './handoff-chain';
import {chainRootOf} from './handoff-number';
import {SESSION_LABEL} from './session-bead';
import {locateSessionBead} from './session-handoff';

export type PriorityBeadRead =
  | {db: string; kind: 'found'; labels: readonly string[]; title: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'notFound'; reason: string};

export type PriorityWrite =
  | {kind: 'failed'; mayHaveWritten: boolean; reason: string}
  | {kind: 'ok'};

/** What the command reads and writes; injected, so tests choose each answer. */
export interface ChainPriorityDeps {
  /** One session bead, read now from the beads DB that holds it, in any repo. */
  locate: (beadId: string) => PriorityBeadRead;
  /** The chain's first session bead (`chainRootOf`). */
  rootOf: (start: {id: string; labels: readonly string[]}) => ChainRoot;
  update: (
    db: string,
    beadId: string,
    change: {addLabels: string[]; removeLabels: string[]},
  ) => PriorityWrite;
}

/** The real reads and writes: the sessions index, then `cwd`'s beads DB. */
export function realChainPriorityDeps(input: {
  cwd: string;
  env: EnvLike;
}): ChainPriorityDeps {
  const {cwd, env} = input;
  const space = findBeadsWorkspace(cwd);
  const fallbackDbs = space.kind === 'found' ? [space.db] : [];
  const readers = realChainReaders({cwd, env, fallbackDbs});
  return {
    locate: (beadId) => {
      const located = locateSessionBead(beadId, env, fallbackDbs);
      if (located.kind === 'failed') return located;
      if (located.kind === 'notFound') {
        return {
          kind: 'notFound',
          reason: `${beadId} was not found in ${located.searched.length > 0 ? located.searched.join(' or ') : 'any beads DB'}`,
        };
      }
      return {
        db: located.db,
        kind: 'found',
        labels: located.labels,
        title: located.title,
      };
    },
    rootOf: (start) => chainRootOf(start, readers),
    update: (db, beadId, change) => {
      // home-base-5igc3.97.4 F8 (D10(a)): a private session never sets a
      // chain's priority in another repo's store. A command in no session
      // (Triage, Justin's terminal) is judged by its working directory.
      const gate = crossStoreWrite({
        ...crossStoreWriter({cwd, env}),
        env,
        targetDb: db,
        what: `the chain priority on ${beadId}`,
      });
      if (gate.kind === 'skipped') {
        return {kind: 'failed', mayHaveWritten: false, reason: gate.reason};
      }
      const written = brUpdate({db, env}, beadId, {
        ...(change.addLabels.length > 0 ? {addLabels: change.addLabels} : {}),
        ...(change.removeLabels.length > 0
          ? {removeLabels: change.removeLabels}
          : {}),
      });
      return written.kind === 'ok'
        ? written
        : {
            kind: 'failed',
            mayHaveWritten: brFailureMayHaveWritten(written),
            reason: describeBrFailed(written),
          };
    },
  };
}

export interface ChainPriorityOptions {
  /** The root or any session bead of the chain, as typed. */
  bead: null | string | undefined;
  cwd?: string;
  deps?: ChainPriorityDeps;
  dryRun: boolean;
  env?: EnvLike;
  /** `0` to `4` or `none`, as typed. */
  priority: null | string | undefined;
}

/**
 * `--json`: always these keys. `previous` and `previousReason` read the root's
 * labels before the write as triage reads them: a number, null with a null
 * reason (no label), or null with why (a label that does not parse).
 */
export interface ChainPriorityJson {
  dryRun: boolean;
  previous: ChainPriority | null;
  previousReason: null | string;
  /** The priority asked for; null for `none`, and for bad input. */
  priority: ChainPriority | null;
  /** Why nothing was written, or what the dry run would write; null when written. */
  reason: null | string;
  /** The chain's root session bead; null when it was not established. */
  root: null | string;
  /** True written; false not written; null when br failed in a way that may have written. */
  written: boolean | null;
}

export interface ChainPriorityOutcome {
  exitCode: 0 | 1 | 2;
  json: ChainPriorityJson;
  lines: string[];
}

function priorityText(priority: ChainPriority | null): string {
  return priority == null ? 'none' : `P${priority}`;
}

/** One `thread chain priority` run. Writes only when it says `written`. */
export function setChainPriority(
  options: ChainPriorityOptions,
): ChainPriorityOutcome {
  const typedBead = options.bead?.trim() ?? '';
  const asked = parseChainPriorityArgument(options.priority);
  const base: ChainPriorityJson = {
    dryRun: options.dryRun,
    previous: null,
    previousReason: null,
    priority: asked.kind === 'set' ? asked.priority : null,
    reason: null,
    root: null,
    written: false,
  };
  const refuse = (exitCode: 1 | 2, reason: string, json = base) => ({
    exitCode,
    json: {...json, reason: `${reason}. Nothing was written.`},
    lines: [`thread chain priority: ${reason}. Nothing was written.`],
  });
  if (typedBead === '') {
    return refuse(
      2,
      'name the chain: its root session bead, or any session bead of it',
    );
  }
  if (asked.kind === 'bad') return refuse(2, asked.reason);
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const deps = options.deps ?? realChainPriorityDeps({cwd, env});

  const start = deps.locate(typedBead);
  if (start.kind !== 'found') return refuse(1, start.reason);
  if (!start.labels.includes(SESSION_LABEL)) {
    return refuse(
      1,
      `${typedBead} is not a session bead (it has no "${SESSION_LABEL}" label)`,
    );
  }
  const root = deps.rootOf({id: typedBead, labels: start.labels});
  if (root.kind === 'unknown') {
    return refuse(
      1,
      `the chain root of ${typedBead} is unknown: ${root.reason}`,
    );
  }
  const rootId = root.root;
  const rootBead = rootId === typedBead ? start : deps.locate(rootId);
  if (rootBead.kind !== 'found') {
    return refuse(
      1,
      `the chain root ${rootId} could not be read: ${rootBead.reason}`,
      {
        ...base,
        root: rootId,
      },
    );
  }
  if (!rootBead.labels.includes(SESSION_LABEL)) {
    return refuse(
      1,
      `the chain root ${rootId} is not a session bead (it has no "${SESSION_LABEL}" label)`,
      {...base, root: rootId},
    );
  }

  const before = readChainPriority(rootBead.labels);
  const json: ChainPriorityJson = {
    ...base,
    previous: before.kind === 'priority' ? before.priority : null,
    previousReason: before.kind === 'unreadable' ? before.reason : null,
    root: rootId,
  };
  const target =
    asked.kind === 'set' ? chainPriorityLabel(asked.priority) : null;
  const existing = chainPriorityLabelsOf(rootBead.labels);
  const removeLabels = existing.filter((label) => label !== target);
  const addLabels =
    target != null && !existing.includes(target) ? [target] : [];
  const wanted = priorityText(json.priority);
  const where = [
    `  Root:    ${rootId} "${rootBead.title}" (${rootBead.db})`,
    ...(rootId === typedBead
      ? []
      : [`  Named:   ${typedBead}, a later session of this chain`]),
    `  Before:  ${before.kind === 'unreadable' ? `unreadable: ${before.reason}` : priorityText(json.previous)}`,
  ];
  if (addLabels.length === 0 && removeLabels.length === 0) {
    const reason = `${rootId} already has chain priority ${wanted}; nothing was written`;
    return {
      exitCode: 0,
      json: {...json, reason},
      lines: [`${reason}.`, ...where],
    };
  }
  const change = [
    ...addLabels.map((label) => `  Add:     ${label}`),
    ...removeLabels.map((label) => `  Remove:  ${label}`),
  ];
  if (options.dryRun) {
    return {
      exitCode: 0,
      json: {
        ...json,
        reason: `dry run: nothing was written; without --dry-run, ${[...addLabels.map((l) => `add ${l}`), ...removeLabels.map((l) => `remove ${l}`)].join(' and ')} on ${rootId}`,
      },
      lines: [
        'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
        ...change,
        ...where,
      ],
    };
  }
  const written = deps.update(rootBead.db, rootId, {addLabels, removeLabels});
  if (written.kind === 'failed') {
    const reason = written.mayHaveWritten
      ? `br was stopped while writing ${rootId}, so its chain priority may or may not be written: ${written.reason}`
      : `${rootId} was NOT changed: ${written.reason}`;
    return {
      exitCode: 1,
      json: {
        ...json,
        reason,
        written: written.mayHaveWritten ? null : false,
      },
      lines: [`thread chain priority: ${reason}`],
    };
  }
  return {
    exitCode: 0,
    json: {...json, written: true},
    lines: [
      asked.kind === 'set'
        ? `✓ Chain priority set to ${wanted}`
        : '✓ Chain priority cleared',
      ...change,
      ...where,
    ],
  };
}

/** The CLI half: print the lines (or one JSON object) and return the exit code. */
export async function runThreadChainPriority(
  options: ChainPriorityOptions & {json: boolean},
): Promise<number> {
  const outcome = setChainPriority(options);
  if (options.json) {
    await writeStdout(`${JSON.stringify(outcome.json, null, 2)}\n`);
  } else if (outcome.exitCode === 0) {
    await writeStdout(`${outcome.lines.join('\n')}\n`);
  } else {
    console.error(outcome.lines.join('\n'));
  }
  return outcome.exitCode;
}
