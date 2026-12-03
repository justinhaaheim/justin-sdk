/**
 * GOAL ATTRIBUTION (home-base-5pvrz, design D2 and D3; dispatch
 * home-base-5pvrz.1): which piece of work a session's cost belongs to, and in
 * what role it was spent. Read by home-base `claude-usage work` (the 30-day
 * cost table) and by the estimates ledger (home-base-5pvrz.2) for a goal's
 * actual. Pure functions over injected readers, plus `realAttributionReaders`.
 *
 * D2 THE CHAIN is a session's handoff links only (`continues:` /
 * `continued-by:`), walked by the quota group walk (`resolveQuotaGroup`) over
 * beads with their spawn links taken off, as home-base claude-usage chains.ts
 * `handoffLinksOnly` does. A spawned session is its own chain. A chain the walk
 * cannot settle (over CHAIN_WALK_LIMIT, two parents, a bead it cannot show) is
 * `unknown` with the walk's reason, never a chain of one.
 *
 * D2 THE GOAL of a chain is the request marked `overarching` whose `sid:`
 * label names a chain member, when there is exactly one; otherwise the one
 * request the members hold together, when there is exactly one; otherwise the
 * chain is untied, with the reason. A mayor chain is never tied: it is the
 * "mayor coordination" bucket. A session's cost is never split among goals.
 * The requests a member holds are its session tree's (readSessionTree): every
 * `request` bead carrying its `sid:` label, plus the old shape, a non-question
 * child of its session bead.
 *
 * D3 THE ROLE of a main transcript: mayor (its bead labelled
 * session-role:mayor, a typed /mayor, or a mayor chain), conductor (labelled
 * session-role:conductor or a typed /conductor, else inherited from its
 * handoff predecessor), or other. A subagent transcript's role is the
 * `agentType` in its `agent-<id>.meta.json`: player, or `subagent: <type>`;
 * a meta that is missing or unreadable is `subagent: unknown`.
 *
 * CRITICAL RULE 7. A requests read that failed is untied with cause
 * `unreadable`, never "no request"; a meta that could not be read is counted
 * apart from one that is missing.
 */
import type {ChainBeadRead} from './handoff-chain';
import type {SessionRequestsRead} from './overarching';
import type {EnvLike} from './paths';
import type {IndexedSession, SessionIndexRead} from './session-index';
import type {ExportIndexRead, TreeIssue} from './session-tree';

import {readFileSync} from 'node:fs';

import {isOverarching, requestsOfTree} from './overarching';
import {type GroupMember, resolveQuotaGroup} from './quota-group';
import {
  CONDUCTOR_ROLE_LABEL,
  CONTINUES_LABEL_PREFIX,
  MAYOR_ROLE_LABEL,
  SID_LABEL_PREFIX,
  SPAWNED_BY_LABEL_PREFIX,
  SPAWNED_LABEL_PREFIX,
} from './session-bead';
import {readSessionIndex, sessionBeadSighting} from './session-index';
import {readExportIndex, readSessionTree} from './session-tree';

type ShowBead = (beadId: string) => ChainBeadRead;

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

export interface AttributionReaders {
  readIndex: () => SessionIndexRead;
  /** The requests one chain member holds, from its session tree. */
  requestsOf: (
    member: GroupMember,
    session: IndexedSession | null,
  ) => SessionRequestsRead;
  /** A bead with its labels and title, wherever the index says it lives. */
  showBead: ShowBead;
}

/** `home-base-jm5kg.16` is `home-base`: bead ids carry their repo's prefix. */
function prefixOf(beadId: string): string {
  const at = beadId.indexOf('.');
  const whole = at === -1 ? beadId : beadId.slice(0, at);
  const dash = whole.lastIndexOf('-');
  return dash === -1 ? whole : whole.slice(0, dash);
}

function showOnce(
  beadId: string,
  readIndex: () => SessionIndexRead,
  readIndexed: (beadsDir: string) => ExportIndexRead,
): ChainBeadRead {
  const index = readIndex();
  if (index.kind !== 'read') {
    return {
      kind: 'failed',
      reason:
        index.kind === 'missing'
          ? `there is no sessions index at ${index.path}`
          : `the sessions index ${index.path} could not be read: ${index.error}`,
    };
  }
  const prefix = prefixOf(beadId);
  const own = new Set<string>();
  const sameRepo = new Set<string>();
  for (const session of index.sessions) {
    for (const sighting of session.sightings) {
      if (sighting.beadId === beadId) own.add(sighting.beadsDir);
      else if (prefixOf(sighting.beadId) === prefix) {
        sameRepo.add(sighting.beadsDir);
      }
    }
  }
  const searched = [...own, ...sameRepo];
  let failure: string | null = null;
  for (const beadsDir of searched) {
    const read = readIndexed(beadsDir);
    if (read.kind === 'failed') {
      failure ??= read.reason;
      continue;
    }
    const records = read.index.byId.get(beadId) ?? [];
    const [record] = records;
    if (record != null) {
      // One id in two exports (a worktree's and its primary's): the first DB
      // searched wins, the bead's own DB before others of its repo.
      return {
        kind: 'found',
        labels: record.issue.labels,
        title: record.issue.title,
      };
    }
    const unparsed = read.index.unparsed.find((line) =>
      line.raw.includes(JSON.stringify(beadId)),
    );
    if (unparsed != null) {
      failure ??= `line ${unparsed.lineNumber} of ${read.index.path} could not be parsed (${unparsed.reason})`;
    }
  }
  if (failure != null) return {kind: 'failed', reason: failure};
  return {
    kind: 'notFound',
    reason:
      searched.length === 0
        ? `the sessions index names no export for ${prefix}`
        : `not found in the exports of ${searched.join(' or ')}`,
  };
}

/**
 * A bead from the exports the sessions index names, never from br (home-base
 * claude-usage chains.ts `showBeadFromExports` says why: under launchd br is a
 * binary whose schema does not match). Its own DBs first, then every DB of the
 * same repo. An export that could not be read may hold the bead, so `notFound`
 * is said only when every one was read.
 */
export function showBeadVia(
  readIndex: () => SessionIndexRead,
  readIndexed: (beadsDir: string) => ExportIndexRead,
): ShowBead {
  const shown = new Map<string, ChainBeadRead>();
  return (beadId) => {
    const hit = shown.get(beadId);
    if (hit != null) return hit;
    const read = showOnce(beadId, readIndex, readIndexed);
    shown.set(beadId, read);
    return read;
  };
}

/** Everything real: the sessions index, and beads from their exports' indexes. */
export function realAttributionReaders(
  env: EnvLike = process.env,
): AttributionReaders {
  let index: SessionIndexRead | null = null;
  const readIndex = (): SessionIndexRead => {
    index ??= readSessionIndex(env);
    return index;
  };
  const indexes = new Map<string, ExportIndexRead>();
  const readIndexed = (beadsDir: string): ExportIndexRead => {
    const hit = indexes.get(beadsDir);
    if (hit != null) return hit;
    const read = readExportIndex(beadsDir);
    indexes.set(beadsDir, read);
    return read;
  };
  return {
    readIndex,
    requestsOf: (member, session) => {
      if (session == null) {
        return {
          kind: 'failed',
          reason: `${member.beadId} is not in the sessions index, so which beads DB holds its requests is unknown`,
        };
      }
      return requestsOfTree(
        readSessionTree({
          beadsDirs: session.sightings.map((sighting) => sighting.beadsDir),
          readIndex: readIndexed,
          sessionBeadId: member.beadId,
          sessionId: member.sessionId,
        }),
      );
    },
    showBead: showBeadVia(readIndex, readIndexed),
  };
}

// ---------------------------------------------------------------------------
// D2: the chain
// ---------------------------------------------------------------------------

/**
 * Beads as the chain walk sees them, with their spawn links taken off, so a
 * spawned session is a chain of its own. The same filter as home-base
 * claude-usage chains.ts `handoffLinksOnly` (its comment has the measurement).
 */
export function withoutSpawnLinks(show: ShowBead): ShowBead {
  return (beadId) => {
    const read = show(beadId);
    if (read.kind !== 'found') return read;
    return {
      ...read,
      labels: read.labels.filter(
        (label) =>
          !label.startsWith(SPAWNED_LABEL_PREFIX) &&
          !label.startsWith(SPAWNED_BY_LABEL_PREFIX),
      ),
    };
  };
}

export type ChainRead =
  | {kind: 'chain'; members: GroupMember[]; root: string}
  | {kind: 'unknown'; reason: string};

/** The handoff chain through `startBeadId` (D2). */
export function chainOf(startBeadId: string, showBead: ShowBead): ChainRead {
  const group = resolveQuotaGroup(startBeadId, withoutSpawnLinks(showBead));
  if (group.kind === 'unknown') return {kind: 'unknown', reason: group.reason};
  return {kind: 'chain', members: group.members, root: group.root};
}

// ---------------------------------------------------------------------------
// D2: the goal
// ---------------------------------------------------------------------------

/** Why a chain has no goal; the cost table counts sessions by this. */
export type UntiedCause =
  | 'chain-unknown'
  | 'no-request'
  | 'no-session-bead'
  | 'not-in-index'
  | 'several-overarching'
  | 'several-requests'
  | 'unreadable';

export type GoalVerdict =
  | {goal: TreeIssue; kind: 'goal'; via: 'only-request' | 'overarching'}
  | {kind: 'mayor'}
  | {cause: UntiedCause; kind: 'untied'; reason: string};

/** The `sid:` values of a bead's labels. */
function sidsOf(labels: readonly string[]): string[] {
  return labels
    .filter((label) => label.startsWith(SID_LABEL_PREFIX))
    .map((label) => label.slice(SID_LABEL_PREFIX.length));
}

/**
 * The goal of a chain (D2), from each member's requests. `isMayorChain` is
 * decided by the caller (`isMayorChain`), because a typed /mayor is in the
 * transcript, not the beads.
 */
export function goalOfChain(input: {
  isMayorChain: boolean;
  members: readonly GroupMember[];
  requestsOf: (member: GroupMember) => SessionRequestsRead;
}): GoalVerdict {
  if (input.isMayorChain) return {kind: 'mayor'};
  const byId = new Map<string, TreeIssue>();
  for (const member of input.members) {
    const read = input.requestsOf(member);
    if (read.kind === 'failed') {
      return {
        cause: 'unreadable',
        kind: 'untied',
        reason: `the requests of ${member.beadId} could not be read: ${read.reason}`,
      };
    }
    for (const request of read.requests) {
      if (!byId.has(request.id)) byId.set(request.id, request);
    }
  }
  const sids = new Set(input.members.map((member) => member.sessionId));
  const requests = [...byId.values()];
  const overarching = requests.filter(
    (request) =>
      isOverarching(request) &&
      sidsOf(request.labels).some((sid) => sids.has(sid)),
  );
  const [only] = overarching;
  if (only != null && overarching.length === 1) {
    return {goal: only, kind: 'goal', via: 'overarching'};
  }
  if (overarching.length > 1) {
    return {
      cause: 'several-overarching',
      kind: 'untied',
      reason: `${overarching.length} overarching requests`,
    };
  }
  const [one] = requests;
  if (one != null && requests.length === 1) {
    return {goal: one, kind: 'goal', via: 'only-request'};
  }
  if (requests.length === 0) {
    return {cause: 'no-request', kind: 'untied', reason: 'no request'};
  }
  return {
    cause: 'several-requests',
    kind: 'untied',
    reason: `${requests.length} requests, none overarching`,
  };
}

// ---------------------------------------------------------------------------
// D3: roles
// ---------------------------------------------------------------------------

export type MainRole = 'conductor' | 'mayor' | 'other';

/** What is known of one chain member for its role. */
export interface MemberFacts {
  beadId: string;
  /** The slash commands its main transcript typed, or null when not read. */
  commands: readonly string[] | null;
  labels: readonly string[];
}

function typed(facts: MemberFacts, command: string): boolean {
  return facts.commands?.includes(command) === true;
}

/** D2/D3: any member labelled mayor or that typed /mayor makes a mayor chain. */
export function isMayorChain(members: readonly MemberFacts[]): boolean {
  return members.some(
    (member) =>
      member.labels.includes(MAYOR_ROLE_LABEL) || typed(member, 'mayor'),
  );
}

/**
 * D3: the role of every member of one chain, by bead id. Conductor passes down
 * the `continues:` link; a predecessor outside `members` passes nothing.
 */
export function mainRolesOf(
  members: readonly MemberFacts[],
): Map<string, MainRole> {
  const roles = new Map<string, MainRole>();
  if (isMayorChain(members)) {
    for (const member of members) roles.set(member.beadId, 'mayor');
    return roles;
  }
  const byId = new Map(members.map((member) => [member.beadId, member]));
  const roleOf = (member: MemberFacts, seen: Set<string>): MainRole => {
    const known = roles.get(member.beadId);
    if (known != null) return known;
    let role: MainRole = 'other';
    if (
      member.labels.includes(CONDUCTOR_ROLE_LABEL) ||
      typed(member, 'conductor')
    ) {
      role = 'conductor';
    } else {
      const parent = member.labels
        .find((label) => label.startsWith(CONTINUES_LABEL_PREFIX))
        ?.slice(CONTINUES_LABEL_PREFIX.length);
      const predecessor = parent == null ? null : byId.get(parent);
      if (predecessor != null && !seen.has(predecessor.beadId)) {
        seen.add(member.beadId);
        role = roleOf(predecessor, seen);
      }
    }
    roles.set(member.beadId, role);
    return role;
  };
  for (const member of members) roleOf(member, new Set());
  return roles;
}

/** The agent type that is a player. */
export const PLAYER_AGENT_TYPE = 'player';

export type SubagentMetaRead =
  | {agentType: string | null; kind: 'read'}
  | {kind: 'failed'; reason: string}
  | {kind: 'missing'};

/** `agent-<id>.jsonl` → `agent-<id>.meta.json`, beside it. */
export function subagentMetaPath(transcriptPath: string): string {
  return transcriptPath.replace(/\.jsonl$/, '.meta.json');
}

/** A subagent's meta file: its `agentType`, missing, or why it failed. */
export function readSubagentMeta(transcriptPath: string): SubagentMetaRead {
  const path = subagentMetaPath(transcriptPath);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as {code?: string}).code === 'ENOENT') return {kind: 'missing'};
    return {kind: 'failed', reason: `${path}: ${String(error)}`};
  }
  try {
    const value: unknown = JSON.parse(text);
    const type =
      typeof value === 'object' && value !== null
        ? (value as {agentType?: unknown}).agentType
        : undefined;
    return {
      agentType: typeof type === 'string' && type !== '' ? type : null,
      kind: 'read',
    };
  } catch (error) {
    return {kind: 'failed', reason: `${path} is not JSON: ${String(error)}`};
  }
}

/** D3: `player`, `subagent: <type>`, or `subagent: unknown`. */
export function subagentRole(meta: SubagentMetaRead): string {
  if (meta.kind !== 'read' || meta.agentType == null)
    return 'subagent: unknown';
  return meta.agentType === PLAYER_AGENT_TYPE
    ? PLAYER_AGENT_TYPE
    : `subagent: ${meta.agentType}`;
}

// ---------------------------------------------------------------------------
// Sessions to goals, and back
// ---------------------------------------------------------------------------

/** D3 with no bead to read: the typed command alone. */
function roleWithoutBead(commands: readonly string[] | null): MainRole {
  if (commands?.includes('mayor') === true) return 'mayor';
  if (commands?.includes('conductor') === true) return 'conductor';
  return 'other';
}

/** One session's attribution. */
export interface SessionAttribution {
  /** The session bead, or null when the index names none. */
  beadId: string | null;
  /** The chain's root bead, or null when no chain was walked. */
  chainRoot: string | null;
  role: MainRole;
  sessionId: string;
  verdict: GoalVerdict;
}

/**
 * Attribute each of `sessions` (D2, D3). `commandsOf` gives a session's typed
 * commands where its transcript was read. Each chain is walked and its goal
 * read once.
 */
export function attributeSessions(input: {
  commandsOf: (sessionId: string) => readonly string[] | null;
  readers: AttributionReaders;
  sessionIds: readonly string[];
}): {indexFailure: string | null; sessions: SessionAttribution[]} {
  const {readers} = input;
  const index = readers.readIndex();
  if (index.kind !== 'read') {
    const reason =
      index.kind === 'missing'
        ? `there is no sessions index at ${index.path}`
        : `the sessions index ${index.path} could not be read: ${index.error}`;
    return {
      indexFailure: reason,
      sessions: input.sessionIds.map((sessionId) => ({
        beadId: null,
        chainRoot: null,
        role: roleWithoutBead(input.commandsOf(sessionId)),
        sessionId,
        verdict: {cause: 'not-in-index', kind: 'untied', reason},
      })),
    };
  }
  const indexed = new Map(
    index.sessions.map((session) => [session.sessionId, session]),
  );
  const chainByBead = new Map<string, ChainRead>();
  const verdictByRoot = new Map<string, GoalVerdict>();
  const rolesByRoot = new Map<string, Map<string, MainRole>>();
  const sessions: SessionAttribution[] = [];
  for (const sessionId of input.sessionIds) {
    const commands = input.commandsOf(sessionId);
    const session = indexed.get(sessionId);
    if (session == null) {
      sessions.push({
        beadId: null,
        chainRoot: null,
        role: roleWithoutBead(commands),
        sessionId,
        verdict: {
          cause: 'not-in-index',
          kind: 'untied',
          reason: 'not in the sessions index',
        },
      });
      continue;
    }
    const beadId = sessionBeadSighting(session.sightings)?.beadId ?? null;
    if (beadId == null) {
      sessions.push({
        beadId: null,
        chainRoot: null,
        role: roleWithoutBead(commands),
        sessionId,
        verdict: {
          cause: 'no-session-bead',
          kind: 'untied',
          reason: 'the sessions index names no session bead for it',
        },
      });
      continue;
    }
    let chain = chainByBead.get(beadId);
    if (chain == null) {
      chain = chainOf(beadId, readers.showBead);
      if (chain.kind === 'chain') {
        for (const member of chain.members) {
          chainByBead.set(member.beadId, chain);
        }
      }
      chainByBead.set(beadId, chain);
    }
    if (chain.kind === 'unknown') {
      const labels = readers.showBead(beadId);
      sessions.push({
        beadId,
        chainRoot: null,
        role:
          mainRolesOf([
            {
              beadId,
              commands,
              labels: labels.kind === 'found' ? labels.labels : [],
            },
          ]).get(beadId) ?? 'other',
        sessionId,
        verdict: {cause: 'chain-unknown', kind: 'untied', reason: chain.reason},
      });
      continue;
    }
    const {members, root} = chain;
    let roles = rolesByRoot.get(root);
    let verdict = verdictByRoot.get(root);
    if (roles == null || verdict == null) {
      const facts: MemberFacts[] = members.map((member) => {
        const shown = readers.showBead(member.beadId);
        return {
          beadId: member.beadId,
          commands: input.commandsOf(member.sessionId),
          labels: shown.kind === 'found' ? shown.labels : [],
        };
      });
      roles = mainRolesOf(facts);
      verdict = goalOfChain({
        isMayorChain: isMayorChain(facts),
        members,
        requestsOf: (member) =>
          readers.requestsOf(member, indexed.get(member.sessionId) ?? null),
      });
      rolesByRoot.set(root, roles);
      verdictByRoot.set(root, verdict);
    }
    sessions.push({
      beadId,
      chainRoot: root,
      role: roles.get(beadId) ?? 'other',
      sessionId,
      verdict,
    });
  }
  return {indexFailure: null, sessions};
}

/** Goal to sessions: every attributed session whose chain's goal is `goalId`. */
export function sessionsOfGoal(
  sessions: readonly SessionAttribution[],
  goalId: string,
): SessionAttribution[] {
  return sessions.filter(
    (session) =>
      session.verdict.kind === 'goal' && session.verdict.goal.id === goalId,
  );
}
