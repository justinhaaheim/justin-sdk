/**
 * A private session never writes into ANOTHER repo's beads store
 * (home-base-5igc3.97 D10(a); built by home-base-5igc3.97.2).
 *
 * The session-bead path writes into the repo's own store, which for a private
 * repo stays on this Mac. But some writes land in another repo's store: the
 * `spawned:` label on a parent session's bead, `thread request --bead` adopting
 * another repo's bead, a stage or an answer written on a bead in another repo.
 * That store's export is committed and pushed (home-base's issues.jsonl goes to
 * GitHub), so a private session's ids, titles and labels would leave the repo.
 *
 * THE RULE. A write is the session's own when the target store's repo root is
 * the root of a store the session's own beads live in. Any other write is
 * skipped when `sessionPrivacy` says private, which includes "cannot be told"
 * (D3: unknown means private). The skip is one line the command prints, and
 * the command never reports the skipped write as done. A public session
 * writes as before.
 *
 * A COMMAND THAT RUNS IN NO CLAUDE SESSION (no session id: Justin's terminal,
 * the triage app's `thread answer --relay` and `thread item`) has no session
 * to be private and no mark to read. It is judged by its working directories
 * alone (cwdsPrivacy): inside a private repo, or unknown, it is private; its
 * own store is the one its working directory is in. Judging it by
 * sessionPrivacy would call every such write private ("names no session") and
 * refuse every triage answer outside the triage app's own repo.
 */

import type {EnvLike} from './paths';

import {dirname, resolve} from 'path';

import {findBeadsWorkspace, resolveRecordedBeadsDb} from '../beads/br';
import {cwdsPrivacy, ownerOf, pathInside, sessionPrivacy} from './privacy';
import {readSessionSightings} from './session-index';

export type CrossStoreVerdict =
  | {kind: 'allowed'}
  | {kind: 'skipped'; reason: string};

/** The repo root a store handle sits in: `<root>/.beads/<db or embeddeddolt>`. */
export function storeRoot(db: string): string {
  return resolve(dirname(dirname(db)));
}

/**
 * Is `targetDb` one of the session's own stores, by repo root? Only the stores
 * its own beads live in count: a working directory does not, since a private
 * repo's session can `cd` into another repo.
 */
export function isOwnStore(input: {
  ownDbs: readonly (null | string | undefined)[];
  targetDb: string;
}): boolean {
  const target = storeRoot(input.targetDb);
  return input.ownDbs.some(
    (own) =>
      own != null &&
      own !== '' &&
      (storeRoot(own) === target || pathInside(storeRoot(own), target)),
  );
}

/**
 * May this session write `what` into `targetDb`? Allowed for its own store
 * and for a public session; skipped, with the reason, for a private one.
 */
export function crossStoreWrite(input: {
  cwds: readonly (null | string | undefined)[];
  env: EnvLike;
  ownDbs: readonly (null | string | undefined)[];
  sessionId: null | string;
  targetDb: string;
  /** What the write is, for the line: "the spawned: label on <id>". */
  what: string;
}): CrossStoreVerdict {
  if (isOwnStore(input)) return {kind: 'allowed'};
  const noSession = input.sessionId == null || input.sessionId === '';
  const owner = ownerOf(input.sessionId, input.cwds);
  const verdict = noSession
    ? cwdsPrivacy(owner.cwds, 'this command', input.env)
    : sessionPrivacy(owner, input.env);
  if (verdict.kind === 'public') return {kind: 'allowed'};
  const who = noSession
    ? 'this command runs in no Claude session and counts as private'
    : 'this session is private';
  return {
    kind: 'skipped',
    reason: `${input.what} was NOT written: ${who} (${verdict.reason}), and ${storeRoot(input.targetDb)} is another repo, so nothing from ${noSession ? 'it' : 'this session'} is written into its beads`,
  };
}

/** Who is writing, for crossStoreWrite: its id, directories and own stores. */
export interface CrossStoreWriter {
  cwds: string[];
  ownDbs: string[];
  sessionId: null | string;
}

/**
 * The writer a command is: `sessionId` (else CLAUDE_CODE_SESSION_ID), its
 * own stores from the sessions index (its `created` sightings, whose
 * checkouts are its directories too), and `cwd`. A command in no session owns
 * the store its working directory is in; a session owns only the stores its
 * beads live in. A sightings read that fails adds nothing, so the gate is
 * stricter, never looser.
 */
export function crossStoreWriter(input: {
  cwd: null | string;
  env: EnvLike;
  sessionId?: null | string;
}): CrossStoreWriter {
  const given = input.sessionId ?? input.env.CLAUDE_CODE_SESSION_ID ?? '';
  const sessionId = given.trim() === '' ? null : given.trim();
  const cwds: string[] = input.cwd == null ? [] : [input.cwd];
  const ownDbs: string[] = [];
  if (sessionId != null) {
    const read = readSessionSightings(sessionId, input.env);
    for (const sighting of read.kind === 'read' ? read.sightings : []) {
      if (sighting.event !== 'created') continue;
      const db = resolveRecordedBeadsDb(sighting.beadsDir);
      if (db.kind === 'found') ownDbs.push(db.db);
      cwds.push(sighting.checkoutPath);
    }
  } else if (input.cwd != null) {
    const space = findBeadsWorkspace(input.cwd);
    if (space.kind === 'found') ownDbs.push(space.db);
  }
  return {cwds, ownDbs, sessionId};
}

/** A cached reason, said about another write: only its subject changes. */
function reasonFor(reason: string, what: string): string {
  const at = reason.indexOf(' was NOT written: ');
  return at < 0 ? reason : `${what}${reason.slice(at)}`;
}

/**
 * crossStoreWrite for one writer, each target store judged once: a command
 * that writes many beads asks per bead and reads privacy once per store.
 */
export function crossStoreGate(
  writer: CrossStoreWriter,
  env: EnvLike,
): (targetDb: string, what: string) => CrossStoreVerdict {
  const judged = new Map<string, CrossStoreVerdict>();
  return (targetDb, what) => {
    const root = storeRoot(targetDb);
    const known = judged.get(root);
    if (known != null) {
      return known.kind === 'allowed'
        ? known
        : {kind: 'skipped', reason: reasonFor(known.reason, what)};
    }
    const verdict = crossStoreWrite({...writer, env, targetDb, what});
    judged.set(root, verdict);
    return verdict;
  };
}
