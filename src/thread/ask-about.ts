/**
 * `thread ask --about <session>` (home-base-zoaly D7): which session a
 * question is about, settled when it is filed.
 *
 * Justin, 2026-12-03: "I think this should be scoped to only when a question
 * is referring to *another session*. Maybe we can just have the agent specify
 * the tab UUID when filing the question". The agent names the session
 * instead (D7: a tab id goes stale when the session hands off or the tab
 * closes), and the report prints the command that finds the live tab.
 *
 * The reference is a chain name, a session bead id or a claude session id.
 * It is checked from files the Claude Code sandbox can read, with NO br read:
 * the mayor files questions inside the sandbox, where another repo's beads DB
 * refuses (F2).
 *
 * - A chain name: `chainTargetOf` (the registry), which gives the chain's
 *   first session bead. That bead is recorded; `thread focus` walks forward
 *   from it to the newest session.
 * - A session bead id: a `created` sighting with that bead in the sessions
 *   index.
 * - A claude session id: that session's `created` sighting in the index,
 *   which names its session bead.
 *
 * Anything else, or anything those files cannot settle (an unreadable index
 * or registry, a session with no `created` sighting), is refused with why.
 * Nothing is filed on a guess (rule 7).
 */

import type {EnvLike} from './paths';
import type {IndexedSession} from './session-index';

import {chainTargetOf} from './chain-command';
import {readSessionIndex, sessionBeadSighting} from './session-index';
import {tildeText} from './value-pieces';

/** How the reference was read, for the asking session's own output. */
export type AboutVia =
  | {kind: 'chain'; name: string}
  | {kind: 'sessionBead'}
  | {kind: 'sessionId'; sessionId: string};

export type AboutSessionResolution =
  | {beadId: string; kind: 'resolved'; via: AboutVia}
  | {kind: 'refused'; reason: string};

/** What --about takes, in the words every refusal ends with. */
const ABOUT_TAKES =
  'give --about a claude session id, a session bead id or a chain name';

/** The sessions index's unreadable lines, said when they may hold the answer. */
function corruptNote(
  path: string,
  corrupt: readonly {lineNumber: number; reason: string}[],
): string {
  if (corrupt.length === 0) return '';
  const where = corrupt
    .map((line) => `line ${line.lineNumber} (${line.reason})`)
    .join(', ');
  return `; ${corrupt.length === 1 ? 'a line' : `${corrupt.length} lines`} of ${tildeText(path)} could not be read, and it may be on ${corrupt.length === 1 ? 'it' : 'one of them'}: ${where}`;
}

/** The session group whose `created` sighting files `beadId`, or null. */
function sessionFiling(
  sessions: readonly IndexedSession[],
  beadId: string,
): IndexedSession | null {
  return (
    sessions.find((session) =>
      session.sightings.some(
        (sighting) =>
          sighting.event === 'created' && sighting.beadId === beadId,
      ),
    ) ?? null
  );
}

/**
 * D7: the session bead `value` names, or why it names none. Reads the
 * chain-name registry (only for a value shaped like a chain name) and the
 * sessions index; runs no process.
 */
export function resolveAboutSession(
  value: string,
  env: EnvLike,
): AboutSessionResolution {
  const refuse = (reason: string): AboutSessionResolution => ({
    kind: 'refused',
    reason,
  });
  const reference = value.trim();
  if (reference === '') {
    return refuse(`--about is empty: ${ABOUT_TAKES}`);
  }

  // A chain name first: the registry is read only for a value shaped like
  // one, and no bead id or session id has that shape.
  const chain = chainTargetOf(reference, env);
  if (chain.kind === 'failed') {
    return refuse(`--about ${reference}: ${tildeText(chain.reason)}`);
  }
  if (chain.kind === 'chain') {
    return {
      beadId: chain.root,
      kind: 'resolved',
      via: {kind: 'chain', name: chain.name},
    };
  }

  const index = readSessionIndex(env);
  if (index.kind === 'failed') {
    return refuse(
      `--about ${reference} could not be checked: the sessions index ${tildeText(index.path)} could not be read (${index.error})`,
    );
  }
  if (index.kind === 'missing') {
    return refuse(
      `--about ${reference} could not be checked: the sessions index ${tildeText(index.path)} does not exist, so no session is known`,
    );
  }

  // A session bead: a `created` sighting files it.
  if (sessionFiling(index.sessions, reference) != null) {
    return {beadId: reference, kind: 'resolved', via: {kind: 'sessionBead'}};
  }

  // A claude session id: its `created` sighting names its session bead.
  const session = index.sessions.find((entry) => entry.sessionId === reference);
  if (session != null) {
    const created = sessionBeadSighting(session.sightings);
    if (created == null) {
      return refuse(
        `--about ${reference}: the sessions index ${tildeText(index.path)} has no session bead for that session (no created sighting, only ${session.sightings.length} adopted-in)${corruptNote(index.path, index.corrupt)}`,
      );
    }
    return {
      beadId: created.beadId,
      kind: 'resolved',
      via: {kind: 'sessionId', sessionId: reference},
    };
  }

  return refuse(
    `--about ${reference} names no known session: it is not a chain name in the registry, nor a session bead or a session id in the sessions index ${tildeText(index.path)}${corruptNote(index.path, index.corrupt)}; ${ABOUT_TAKES}`,
  );
}
