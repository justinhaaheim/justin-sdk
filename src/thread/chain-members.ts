/**
 * home-base-5igc3.87: which sessions continue-request's read must load, so
 * the Submit and Continue button does not wait for the whole inbox.
 *
 * MEMBERSHIP IS THE FOLD'S RULE, NOT THE WALK'S (the conductor's decision of
 * 2026-12-11, design of home-base-5igc3.87). A link is read from EITHER half,
 * `continues:<older>` on the newer bead or `continued-by:<newer>` on the older
 * one, exactly as `chainIndex` (chain-fold.ts) reads it; this module calls
 * `chainIndex` itself, so the two cannot drift. `walkChain` (chain-walk.ts)
 * is NOT used: its back step follows only `continues:`, so a link written on
 * the older bead alone would end the walk and drop that predecessor's
 * questions silently.
 *
 * The component is the named session's connected component in the link graph
 * of EVERY session bead the sessions index names. It is a superset of the
 * fold group the session heads: the fold reaches a member only through links,
 * and every head that could claim a member (a fork's other branch) is linked
 * to it too, so the fold over the component's sessions places the named
 * session's members exactly as the fold over every session does.
 *
 * Critical rule 7: a link that could not be read never shrinks the component.
 * When any indexed session bead's labels are unknown (no export holds it),
 * that bead could link into the component, so the answer is `unknown`, never
 * a shorter list, and the caller reads the whole inbox instead.
 */

import type {SessionIndexRead} from './session-index';
import type {ExportIndexRead, TreeIssue} from './session-tree';

import {chainIndex} from './chain-fold';
import {sessionBeadSighting} from './session-index';
import {indexedRecordsMatching, newestRecord} from './session-tree';

/** One session bead and its labels; null labels: no export holds it. */
export interface BeadLinks {
  beadId: string;
  labels: readonly string[] | null;
}

export type ChainComponent =
  /** Every bead linked to the start, the start first, then in input order. */
  | {beadIds: string[]; kind: 'component'}
  /** A bead whose labels are unknown could be a member: never a short list. */
  | {kind: 'unknown'; unreadable: string[]};

/**
 * The start bead's connected component, each link read from either half
 * (`chainIndex`). Pure. Unknown when any bead's labels are null, whether or
 * not it looks linked: its own labels are the half that would say so.
 */
export function chainComponent(input: {
  beads: readonly BeadLinks[];
  start: string;
}): ChainComponent {
  const unreadable = input.beads
    .filter((bead) => bead.labels == null)
    .map((bead) => bead.beadId);
  if (unreadable.length > 0) return {kind: 'unknown', unreadable};
  const {predecessors} = chainIndex(input.beads, (bead) => bead);
  // Undirected: a link joins its two beads whichever half wrote it.
  const neighbours = new Map<string, Set<string>>();
  const join = (a: string, b: string): void => {
    const set = neighbours.get(a) ?? new Set<string>();
    set.add(b);
    neighbours.set(a, set);
  };
  for (const [newer, olders] of predecessors) {
    for (const older of olders) {
      join(newer, older);
      join(older, newer);
    }
  }
  const seen = new Set<string>([input.start]);
  const queue = [input.start];
  for (let next = queue.shift(); next != null; next = queue.shift()) {
    for (const other of neighbours.get(next) ?? []) {
      if (seen.has(other)) continue;
      seen.add(other);
      queue.push(other);
    }
  }
  const order = input.beads.map((bead) => bead.beadId);
  return {
    beadIds: [
      input.start,
      ...order.filter((id) => id !== input.start && seen.has(id)),
      // A bead only another bead's label names (not in the index) is kept
      // too: the fold lists it as outside, and the load cannot hold it.
      ...[...seen].filter((id) => id !== input.start && !order.includes(id)),
    ],
    kind: 'component',
  };
}

/** One indexed session bead, the sessions it is the session bead of, and where it is read. */
export interface IndexedSessionBead {
  beadId: string;
  /** Its `created` sighting's `.beads/` first, then every other its sessions name. */
  beadsDirs: string[];
  /** Lowercase session ids whose newest `created` sighting names it. */
  sessionIds: string[];
}

/**
 * Every session bead of the index: each session's newest `created` sighting
 * (`sessionBeadSighting`, the bead `loadSession` reads), in index order. A
 * session with no `created` sighting has no session bead and is in no chain.
 */
export function indexedSessionBeads(
  sessions: Extract<SessionIndexRead, {kind: 'read'}>['sessions'],
): IndexedSessionBead[] {
  const byBead = new Map<string, IndexedSessionBead>();
  for (const session of sessions) {
    const created = sessionBeadSighting(session.sightings);
    if (created == null) continue;
    const entry = byBead.get(created.beadId) ?? {
      beadId: created.beadId,
      beadsDirs: [],
      sessionIds: [],
    };
    // loadSession's order: the session bead's own DB, then every other.
    for (const dir of [
      created.beadsDir,
      ...session.sightings.map((sighting) => sighting.beadsDir),
    ]) {
      if (!entry.beadsDirs.includes(dir)) entry.beadsDirs.push(dir);
    }
    entry.sessionIds.push(session.sessionId.toLowerCase());
    byBead.set(created.beadId, entry);
  }
  return [...byBead.values()];
}

/** A session bead's labels as the exports hold them, or why they are unknown. */
export type BeadLabelsRead =
  | {kind: 'read'; labels: readonly string[]}
  | {kind: 'unreadable'; reason: string};

/**
 * The session bead's labels from the exports of `beadsDirs`, as
 * `readSessionTree` finds the session bead (the same needle, the newest
 * record over every export that holds it). A bead no export holds is
 * unreadable with every export's reason: its links are not known.
 */
export function readBeadLabels(input: {
  beadId: string;
  beadsDirs: readonly string[];
  readIndex: (beadsDir: string) => ExportIndexRead;
}): BeadLabelsRead {
  const found: TreeIssue[] = [];
  const problems: string[] = [];
  const needle = `"id":${JSON.stringify(input.beadId)}`;
  for (const dir of input.beadsDirs) {
    const read = input.readIndex(dir);
    if (read.kind === 'failed') {
      problems.push(read.reason);
      continue;
    }
    const matched = indexedRecordsMatching(
      read.index,
      [needle],
      read.index.byId.get(input.beadId) ?? [],
    );
    if (!matched.ok) {
      problems.push(matched.reason);
      continue;
    }
    found.push(...matched.issues.filter((issue) => issue.id === input.beadId));
  }
  const newest = newestRecord(found);
  if (newest != null) return {kind: 'read', labels: newest.issue.labels};
  return {
    kind: 'unreadable',
    reason:
      problems.length > 0
        ? `${input.beadId} could not be read: ${problems.join('; ')}`
        : `${input.beadId} is in no export of ${input.beadsDirs.join(' or ')}`,
  };
}

/** Which sessions the read loads, or why it reads them all. */
export type ChainSessionsPlan =
  | {
      kind: 'chain';
      /** Lowercase session ids, the named session's first. */
      sessionIds: string[];
    }
  | {because: string; kind: 'whole'};

/**
 * The sessions of the named session's component, from the index and each
 * session bead's labels. Every way the component may be short reads the
 * whole inbox instead, with why: the index unreadable or missing, no session
 * bead for the named session, or any indexed session bead unreadable from
 * its export.
 */
export function chainSessionsPlan(input: {
  index: SessionIndexRead;
  readLabels: (bead: IndexedSessionBead) => BeadLabelsRead;
  sessionId: string;
}): ChainSessionsPlan {
  const {index} = input;
  if (index.kind === 'failed') {
    return {
      because: `the sessions index ${index.path} could not be read: ${index.error}`,
      kind: 'whole',
    };
  }
  if (index.kind === 'missing') {
    return {
      because: `there is no sessions index at ${index.path}`,
      kind: 'whole',
    };
  }
  const wanted = input.sessionId.toLowerCase();
  const beads = indexedSessionBeads(index.sessions);
  const start = beads.find((bead) => bead.sessionIds.includes(wanted));
  if (start == null) {
    return {
      because: `the sessions index records no session bead for session ${input.sessionId}`,
      kind: 'whole',
    };
  }
  const reasons = new Map<string, string>();
  const links: BeadLinks[] = beads.map((bead) => {
    const read = input.readLabels(bead);
    if (read.kind === 'unreadable') reasons.set(bead.beadId, read.reason);
    return {
      beadId: bead.beadId,
      labels: read.kind === 'read' ? read.labels : null,
    };
  });
  const component = chainComponent({beads: links, start: start.beadId});
  if (component.kind === 'unknown') {
    const [first] = component.unreadable;
    const firstWhy = first == null ? '' : `: ${reasons.get(first) ?? first}`;
    return {
      because: `${component.unreadable.length} session ${component.unreadable.length === 1 ? 'bead' : 'beads'} of the sessions index could not be read from ${component.unreadable.length === 1 ? 'its export' : 'their exports'}, so a link to this session may be unknown (${component.unreadable.slice(0, 5).join(', ')}${component.unreadable.length > 5 ? ', …' : ''})${firstWhy}`,
      kind: 'whole',
    };
  }
  const byBead = new Map(beads.map((bead) => [bead.beadId, bead]));
  const sessionIds = [wanted];
  for (const beadId of component.beadIds) {
    for (const id of byBead.get(beadId)?.sessionIds ?? []) {
      if (!sessionIds.includes(id)) sessionIds.push(id);
    }
  }
  return {kind: 'chain', sessionIds};
}
