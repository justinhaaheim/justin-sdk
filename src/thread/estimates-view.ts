/**
 * `thread estimates` (home-base-5pvrz.2, epic home-base-5pvrz D6): each
 * estimated goal's first and latest estimate beside its ACTUAL, measured when
 * it runs and never stored. Read-only.
 *
 * THE ACTUAL (D1, D2). Candidate sessions are the goal bead's `sid:` labels,
 * plus every member of each one's handoff chain (`chainOf`: a successor shares
 * its predecessor's goal through the chain and may carry no `sid:` label on
 * it). Goal attribution (`attributeSessions`, then `sessionsOfGoal`) keeps the
 * ones whose chain's goal is this bead. Each kept session is priced with
 * session-cost.ts over its main transcript and its subagent transcripts, every
 * request once (the per-session pattern of quota-member-cost.ts
 * `estimateFiles`; never `measureGroupSpend`, which counts only spend after the
 * last typed line and walks spawn links). The typed slash commands D3 needs
 * are read in the same pass over the main transcript.
 *
 * CRITICAL RULE 7. A transcript that is missing or unreadable, a model with no
 * list price, a sessions index that cannot be read, or a candidate whose chain
 * or requests could not be read makes the actual "at least $X" with each
 * reason. Candidates left out by a D2 verdict (a mayor chain, another goal,
 * several requests with none overarching) are counted with their reason, never
 * dropped silently.
 */

import type {CostRequest} from '../session-cost';
import type {AttributionReaders, GoalVerdict} from './goal-attribution';
import type {EnvLike} from './paths';

import {
  fieldLines,
  type OutputStyle,
  outputStyle,
  sectionHeader,
  spacedList,
  stepColumn,
  wrapHanging,
} from '../cli-style';
import {
  estimateCost,
  readTranscriptRequests,
  subagentTranscriptPaths,
} from '../session-cost';
import {writeStdout} from '../write-stdout';
import {
  type EstimateLine,
  findGoalBead,
  type GoalBead,
  type GoalLookup,
  type GoalReaders,
  type LedgerRead,
  readEstimatesLedger,
  realGoalReaders,
} from './estimates-ledger';
import {findTranscript} from './facts';
import {
  attributeSessions,
  chainOf,
  realAttributionReaders,
  sessionsOfGoal,
} from './goal-attribution';
import {SESSION_LABEL, SID_LABEL_PREFIX} from './session-bead';
import {type IndexedSession, sessionBeadSighting} from './session-index';

// ---------------------------------------------------------------------------
// One session's cost and typed commands
// ---------------------------------------------------------------------------

export type SessionCost =
  | {files: number; kind: 'known'; usd: number}
  | {kind: 'unknown'; lowerBoundUsd: number | null; reason: string};

export interface PricedSession {
  /** Slash commands typed in the main transcript, or null when not read. */
  commands: string[] | null;
  cost: SessionCost;
}

const COMMAND_MARKER = '<command-name>';
const COMMAND_NAME = /<command-name>\/?([^<\s]+)<\/command-name>/g;

/**
 * The slash commands a `user` record typed, without the slash: the same rule as
 * home-base claude-usage calibrate.ts `typedCommandsOf`, which the SDK cannot
 * import. Meta records and tool results (array content) are not typed.
 */
export function typedCommandsOf(record: Record<string, unknown>): string[] {
  if (record.type !== 'user' || record.isMeta === true) return [];
  const message = record.message;
  const content =
    message != null && typeof message === 'object' && !Array.isArray(message)
      ? (message as Record<string, unknown>).content
      : undefined;
  if (typeof content !== 'string') return [];
  return [...content.matchAll(COMMAND_NAME)].flatMap((match) =>
    match[1] == null ? [] : [match[1]],
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Price one session (main transcript plus subagents, each request once) and
 * read its typed commands in the same pass.
 */
export async function priceSession(
  sessionId: string,
  env: EnvLike,
): Promise<PricedSession> {
  const found = findTranscript(sessionId, env);
  if (found.status !== 'found') {
    return {
      commands: null,
      cost: {
        kind: 'unknown',
        lowerBoundUsd: null,
        reason:
          found.status === 'failed'
            ? `its transcript could not be looked for: ${found.error}`
            : `no transcript under ${found.searched}`,
      },
    };
  }
  let files: string[];
  try {
    files = [found.path, ...subagentTranscriptPaths(found.path)];
  } catch (error) {
    return {
      commands: null,
      cost: {
        kind: 'unknown',
        lowerBoundUsd: null,
        reason: `its subagent transcripts could not be listed: ${errorText(error)}`,
      },
    };
  }
  const requests = new Map<string, CostRequest>();
  const commands: string[] = [];
  for (const file of files) {
    try {
      await readTranscriptRequests(
        file,
        requests,
        file === found.path
          ? {
              alsoParse: [COMMAND_MARKER],
              onRecord: (record) => commands.push(...typedCommandsOf(record)),
            }
          : {},
      );
    } catch (error) {
      return {
        commands: file === found.path ? null : commands,
        cost: {
          kind: 'unknown',
          lowerBoundUsd: null,
          reason: `${file} could not be read: ${errorText(error)}`,
        },
      };
    }
  }
  const estimate = estimateCost(requests.values());
  if (estimate.usd == null) {
    return {
      commands,
      cost: {
        kind: 'unknown',
        lowerBoundUsd: estimate.pricedUsd,
        reason: `${estimate.unpricedParts} part(s) used a model with no list price`,
      },
    };
  }
  return {
    commands,
    cost: {files: files.length, kind: 'known', usd: estimate.usd},
  };
}

// ---------------------------------------------------------------------------
// The actual of one goal
// ---------------------------------------------------------------------------

export interface TiedSession {
  beadId: string | null;
  cost: SessionCost;
  sessionId: string;
}

export interface LeftOut {
  /** Whether the reason is a failure to read, so the session might belong. */
  couldBelong: boolean;
  reason: string;
  sessionIds: string[];
}

export type GoalActual =
  | {
      /** Every candidate session, tied or not. */
      candidates: number;
      /** Reasons the figure is a lower bound; empty when it is the whole. */
      incomplete: string[];
      kind: 'measured';
      leftOut: LeftOut[];
      tied: TiedSession[];
      /** Known dollars plus every lower bound. */
      usd: number;
    }
  /**
   * No session is tied (F1, critical rule 7): no dollar figure at all, never
   * $0 read as a measured whole. `usd` is null so --json says the same.
   */
  | {
      candidates: number;
      /** Why a session that might belong could not be tied, as for 'measured'. */
      incomplete: string[];
      kind: 'none-tied';
      leftOut: LeftOut[];
      usd: null;
    }
  | {kind: 'unmeasured'; reason: string};

export interface ActualReaders {
  attribution: AttributionReaders;
  price: (sessionId: string) => Promise<PricedSession>;
}

/** The sids of a bead's labels. */
function sidsOf(labels: readonly string[]): string[] {
  return labels
    .filter((label) => label.startsWith(SID_LABEL_PREFIX))
    .map((label) => label.slice(SID_LABEL_PREFIX.length));
}

/** Why a candidate was not tied to `goalId`, and whether it could still belong. */
function leftOutReason(
  verdict: GoalVerdict,
  goalId: string,
): {couldBelong: boolean; reason: string} {
  if (verdict.kind === 'mayor') {
    return {couldBelong: false, reason: 'mayor coordination (never tied, D2)'};
  }
  if (verdict.kind === 'goal') {
    return {
      couldBelong: false,
      reason: `its chain's goal is ${verdict.goal.id}, not ${goalId}`,
    };
  }
  const couldBelong =
    verdict.cause === 'chain-unknown' ||
    verdict.cause === 'unreadable' ||
    verdict.cause === 'not-in-index' ||
    verdict.cause === 'no-session-bead';
  return {couldBelong, reason: `untied: ${verdict.reason}`};
}

/**
 * The candidates of a goal: its `sid:` sessions and every member of each one's
 * handoff chain, in a stable order.
 */
export function candidateSessions(
  goal: GoalBead,
  readers: AttributionReaders,
): string[] {
  const candidates: string[] = [];
  const add = (sessionId: string): void => {
    if (!candidates.includes(sessionId)) candidates.push(sessionId);
  };
  const index = readers.readIndex();
  const indexed = new Map<string, IndexedSession>(
    index.kind === 'read'
      ? index.sessions.map((session) => [session.sessionId, session])
      : [],
  );
  for (const sid of sidsOf(goal.labels)) {
    add(sid);
    const session = indexed.get(sid);
    const beadId =
      session == null
        ? null
        : (sessionBeadSighting(session.sightings)?.beadId ?? null);
    if (beadId == null) continue;
    const chain = chainOf(beadId, readers.showBead);
    if (chain.kind !== 'chain') continue;
    for (const member of chain.members) add(member.sessionId);
  }
  // F2: an old-shape request is a non-question child of its session bead and
  // may carry no sid: label of that session, though readSessionTree counts it
  // as that session's request. Its parent, when it is a session bead with one
  // sid: label, is a candidate, and so is its chain.
  for (const parentId of goal.parentIds) {
    const parent = readers.showBead(parentId);
    if (parent.kind !== 'found' || !parent.labels.includes(SESSION_LABEL)) {
      continue;
    }
    const sids = sidsOf(parent.labels);
    const [sid] = sids;
    if (sid == null || sids.length !== 1) continue;
    add(sid);
    const chain = chainOf(parentId, readers.showBead);
    if (chain.kind !== 'chain') continue;
    for (const member of chain.members) add(member.sessionId);
  }
  return candidates;
}

/** Measure one goal's actual now (D2 attribution, D1 pricing). */
export async function measureGoalActual(
  goal: GoalBead,
  readers: ActualReaders,
): Promise<GoalActual> {
  const candidates = candidateSessions(goal, readers.attribution);
  const priced = new Map<string, PricedSession>();
  for (const sessionId of candidates) {
    priced.set(sessionId, await readers.price(sessionId));
  }
  const attributed = attributeSessions({
    commandsOf: (sessionId) => priced.get(sessionId)?.commands ?? null,
    readers: readers.attribution,
    sessionIds: candidates,
  });
  const incomplete: string[] = [];
  if (attributed.indexFailure != null) {
    incomplete.push(
      `no session could be tied, because ${attributed.indexFailure}`,
    );
  }
  const tiedIds = new Set(
    sessionsOfGoal(attributed.sessions, goal.id).map(
      (session) => session.sessionId,
    ),
  );
  const tied: TiedSession[] = [];
  const leftOutBy = new Map<string, LeftOut>();
  let usd = 0;
  for (const session of attributed.sessions) {
    if (tiedIds.has(session.sessionId)) {
      const cost = priced.get(session.sessionId)?.cost ?? {
        kind: 'unknown' as const,
        lowerBoundUsd: null,
        reason: 'it was not priced',
      };
      tied.push({beadId: session.beadId, cost, sessionId: session.sessionId});
      if (cost.kind === 'known') usd += cost.usd;
      else {
        usd += cost.lowerBoundUsd ?? 0;
        incomplete.push(`${session.sessionId}: ${cost.reason}`);
      }
      continue;
    }
    const why = leftOutReason(session.verdict, goal.id);
    const group = leftOutBy.get(why.reason) ?? {
      couldBelong: why.couldBelong,
      reason: why.reason,
      sessionIds: [],
    };
    group.sessionIds.push(session.sessionId);
    leftOutBy.set(why.reason, group);
  }
  const leftOut = [...leftOutBy.values()];
  for (const group of leftOut) {
    if (group.couldBelong && attributed.indexFailure == null) {
      incomplete.push(
        `${group.sessionIds.length} candidate ${group.sessionIds.length === 1 ? 'session' : 'sessions'} could not be tied or ruled out (${group.reason})`,
      );
    }
  }
  if (tied.length === 0) {
    return {
      candidates: candidates.length,
      incomplete,
      kind: 'none-tied',
      leftOut,
      usd: null,
    };
  }
  return {
    candidates: candidates.length,
    incomplete,
    kind: 'measured',
    leftOut,
    tied,
    usd,
  };
}

// ---------------------------------------------------------------------------
// Every estimated goal
// ---------------------------------------------------------------------------

export interface GoalReport {
  actual: GoalActual;
  first: EstimateLine;
  goal: GoalLookup;
  goalId: string;
  /** Null when the goal has one estimate. */
  latest: EstimateLine | null;
  /** How many estimates the ledger holds for it. */
  recorded: number;
}

export interface EstimatesReport {
  goals: GoalReport[];
  ledger: LedgerRead;
}

/** Group the ledger by goal, in order of first estimate, and measure each. */
export async function gatherEstimates(input: {
  actualReaders: ActualReaders;
  goalFilter: string | null;
  goalReaders: GoalReaders;
  ledger: LedgerRead;
}): Promise<EstimatesReport> {
  const {ledger} = input;
  if (ledger.kind !== 'read') return {goals: [], ledger};
  const byGoal = new Map<string, EstimateLine[]>();
  for (const entry of ledger.entries) {
    if (input.goalFilter != null && entry.line.goal !== input.goalFilter) {
      continue;
    }
    const list = byGoal.get(entry.line.goal) ?? [];
    list.push(entry.line);
    byGoal.set(entry.line.goal, list);
  }
  const goals: GoalReport[] = [];
  for (const [goalId, lines] of byGoal) {
    const [first] = lines;
    if (first == null) continue;
    const last = lines[lines.length - 1] ?? first;
    const goal = findGoalBead({
      first: [...new Set(lines.map((line) => line.beadsDir))],
      goalId,
      readers: input.goalReaders,
    });
    const actual: GoalActual =
      goal.kind === 'found'
        ? await measureGoalActual(goal.bead, input.actualReaders)
        : {
            kind: 'unmeasured',
            reason:
              goal.kind === 'failed'
                ? goal.reason
                : `the goal bead is in none of ${goal.searched.join(', ')}`,
          };
    goals.push({
      actual,
      first,
      goal,
      goalId,
      latest: lines.length > 1 ? last : null,
      recorded: lines.length,
    });
  }
  return {goals, ledger};
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function estimateValue(line: EstimateLine): string {
  const sessions =
    line.sessions == null
      ? ''
      : `, ${plural(line.sessions, 'session', 'sessions')}`;
  const by =
    line.sessionId == null
      ? 'no session recorded'
      : `session ${line.sessionId}${line.sessionBeadId == null ? '' : ` (${line.sessionBeadId})`}`;
  return `${money(line.usd)}${sessions}\non ${line.at}, by ${by}`;
}

/** "1.31×", or "at least 1.31×" for a lower bound. */
function ratio(actual: number, estimate: number, lowerBound: boolean): string {
  return `${lowerBound ? 'at least ' : ''}${(actual / estimate).toFixed(2)}×`;
}

function goalBlock(report: GoalReport, style: OutputStyle): string {
  const {actual, first, goal, latest} = report;
  const title =
    goal.kind === 'found' ? goal.bead.title : '(title unknown: see actual)';
  const header = wrapHanging(`${report.goalId} · ${title}`, {
    hang: stepColumn(1),
    indent: stepColumn(0),
    width: style.width,
  });
  const fields = [
    {
      label: 'status',
      value:
        goal.kind === 'found'
          ? goal.bead.status === 'closed' || goal.bead.status === 'open'
            ? goal.bead.status
            : `open (${goal.bead.status})`
          : 'unknown',
    },
    {label: 'first estimate', value: estimateValue(first)},
    {label: 'its basis', value: first.basis},
  ];
  if (latest != null) {
    fields.push(
      {
        label: 'latest estimate',
        value: `${estimateValue(latest)}\n(${plural(report.recorded, 'estimate', 'estimates')} recorded)`,
      },
      {label: 'its basis', value: latest.basis},
    );
  }
  if (actual.kind === 'unmeasured') {
    fields.push({
      label: 'actual',
      value: `could not be measured: ${actual.reason}`,
    });
  } else {
    if (actual.kind === 'none-tied') {
      // F1: no dollars and no ratio when nothing is tied.
      fields.push({
        label: 'actual',
        value:
          'no session is tied to this goal yet (D2), so there is no figure',
      });
      if (actual.incomplete.length > 0) {
        fields.push({
          label: 'might belong',
          value: actual.incomplete.join('\n'),
        });
      }
    } else {
      const lowerBound = actual.incomplete.length > 0;
      fields.push({
        label: 'actual',
        value: `${lowerBound ? 'at least ' : ''}${money(actual.usd)} over ${plural(actual.tied.length, 'session', 'sessions')} tied to this goal (D2), subagents included`,
      });
      if (lowerBound) {
        fields.push({
          label: 'why at least',
          value: actual.incomplete.join('\n'),
        });
      }
      const against = [
        `${ratio(actual.usd, first.usd, lowerBound)} the first estimate`,
        ...(latest == null
          ? []
          : [
              `${ratio(actual.usd, latest.usd, lowerBound)} the latest estimate`,
            ]),
      ];
      fields.push({label: 'actual against', value: against.join('\n')});
    }
    const leftCount = actual.leftOut.reduce(
      (sum, group) => sum + group.sessionIds.length,
      0,
    );
    fields.push({
      label: 'left out',
      value:
        leftCount === 0
          ? `none of ${plural(actual.candidates, 'candidate session', 'candidate sessions')}`
          : [
              `${leftCount} of ${plural(actual.candidates, 'candidate session', 'candidate sessions')}:`,
              ...actual.leftOut.map(
                (group) => `${group.sessionIds.length}: ${group.reason}`,
              ),
            ].join('\n'),
    });
  }
  return `${header}\n${fieldLines(fields, {
    color: style.color,
    indent: stepColumn(1),
    width: style.width,
  })}`;
}

/** The whole view, and its exit code. */
export function renderEstimates(
  report: EstimatesReport,
  input: {goalFilter: string | null; style: OutputStyle},
): {exitCode: 0 | 1; text: string} {
  const {ledger} = report;
  const {style} = input;
  const head = sectionHeader('Estimates against actuals', {
    color: style.color,
    emoji: '📒',
  });
  const body = (lines: string): string =>
    wrapHanging(lines, {
      hang: stepColumn(0),
      indent: stepColumn(0),
      width: style.width,
    });
  if (ledger.kind === 'missing') {
    return {
      exitCode: 0,
      text: `${spacedList([head, body(`No estimate has been recorded: ${ledger.path} does not exist.`)])}\n`,
    };
  }
  if (ledger.kind === 'failed') {
    return {
      exitCode: 1,
      text: `${spacedList([head, body(`The ledger ${ledger.path} could not be read: ${ledger.error}`)])}\n`,
    };
  }
  const blocks = [head];
  if (report.goals.length === 0) {
    blocks.push(
      body(
        input.goalFilter == null
          ? `No estimate in ${ledger.path}.`
          : `No estimate for ${input.goalFilter} in ${ledger.path}.`,
      ),
    );
  }
  for (const goal of report.goals) blocks.push(goalBlock(goal, style));
  blocks.push(
    body(
      `Ledger: ${ledger.path}. The actual is measured now, at list price, from each tied session's transcripts; it is never stored.`,
    ),
  );
  let exitCode: 0 | 1 = 0;
  if (ledger.malformed.length > 0) {
    exitCode = 1;
    blocks.push(
      sectionHeader('Ledger lines that could not be read', {
        color: style.color,
        emoji: '⚠️',
      }),
      body(
        ledger.malformed
          .map(
            (line) =>
              `line ${line.lineNumber}: ${line.reason}\n    ${line.text}`,
          )
          .join('\n\n'),
      ),
    );
  }
  if (report.goals.some((goal) => goal.goal.kind === 'failed')) exitCode = 1;
  return {exitCode, text: `${spacedList(blocks)}\n`};
}

/** The same report as JSON, for `--json`. */
export function estimatesJson(report: EstimatesReport): unknown {
  const {ledger} = report;
  return {
    goals: report.goals.map((goal) => ({
      actual: goal.actual,
      first: goal.first,
      goal:
        goal.goal.kind === 'found'
          ? {
              id: goal.goalId,
              kind: 'found',
              repo: goal.goal.bead.repo,
              status: goal.goal.bead.status,
              title: goal.goal.bead.title,
            }
          : {id: goal.goalId, ...goal.goal},
      latest: goal.latest,
      recorded: goal.recorded,
    })),
    ledger:
      ledger.kind === 'read'
        ? {kind: 'read', malformed: ledger.malformed, path: ledger.path}
        : ledger,
  };
}

export async function runThreadEstimates(input: {
  goal: string | null;
  json: boolean;
}): Promise<number> {
  const env = process.env;
  const report = await gatherEstimates({
    actualReaders: {
      attribution: realAttributionReaders(env),
      price: (sessionId) => priceSession(sessionId, env),
    },
    goalFilter: input.goal,
    goalReaders: realGoalReaders(env),
    ledger: readEstimatesLedger(env),
  });
  const rendered = renderEstimates(report, {
    goalFilter: input.goal,
    style: outputStyle(process.stdout, env),
  });
  await writeStdout(
    input.json
      ? `${JSON.stringify(estimatesJson(report), null, 2)}\n`
      : rendered.text,
  );
  return rendered.exitCode;
}
