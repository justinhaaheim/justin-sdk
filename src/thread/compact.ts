/**
 * Compaction as a handoff (home-base-13h2s.7, dispatch home-base-13h2s.7.1;
 * every session since home-base-5igc3.68.1).
 *
 * A session may continue IN PLACE by compaction instead of handing off to a
 * new tab. Behind `componentConfig.thread.handoff.compact`, default false
 * (D1). With it on, every top-level session whose bead can be read is in
 * scope; until 2026-12-13 only mayor sessions were (home-base-5igc3.68 D1).
 * With it off, nothing here writes or prints anything, and every caller keeps
 * its old output byte for byte.
 *
 *   BEFORE (D3)  `thread handoff` (no --to), in handoff-compaction.ts since
 *                home-base-13h2s.7.9: notes the session bead, prints and saves
 *                the handoff block, and writes the compaction request
 *                <threads state dir>/compactions/<session id>.json, which the
 *                compact-handoff mod acts on when the turn ends. Bare
 *                `thread compact` refuses and points there
 *                (FOLDED_INTO_HANDOFF).
 *   DURING (D4)  `thread compact-guidance --hook`, a PreCompact handler: prints
 *                the guidance plus the saved note as PLAIN stdout (Claude Code
 *                uses a PreCompact hook's stdout as the summary instructions;
 *                F6), and appends {at, trigger, hadCustomInstructions} to
 *                <threads state dir>/compactions/<session id>.jsonl. Never
 *                blocks: every path exits 0.
 *   AFTER (D5)   session-start on source `compact` adds a short, factual
 *                context (`afterCompactionContext`), and `thread compact
 *                --done` answers the pending question, notes "continued by
 *                compaction #N (<trigger>)" and prints the fresh block.
 *
 * Nothing here starts a compaction, types into a tab or starts claude (D7).
 *
 * LOADED LAZILY, ALWAYS. This module reaches session-select, and through it
 * paths.ts and zod (thread/config). Hooks on cli-main's static import tree
 * (session-start, usage-check) must reach it with `await import`, never a
 * static import (tests/health-notices-cli.test.ts "zod is NOT statically
 * reachable").
 */

import type {EnvLike} from './paths';
import type {CompactionIterationReconcile} from './session-handoff';

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {dirname, join, resolve} from 'path';

import {SDK_HANDOFF_CALL, sdkRun} from '../sdk-invocation';
import {
  appendCompactionStart,
  COMPACT_TRIAL_ENV_NAME,
  type CompactionSeen,
  compactionSkippedPath,
  compactionStartsPath,
  readCompactBoundaries,
  subagentCompactionReason,
  usableSessionId,
} from './compaction-count';
import {findTranscript} from './facts';
import {threadsStateDir} from './paths';
import {handoffNumberText, stampedHandoffNumber} from './session-name';
import {selectSession, sessionIdFrom} from './session-select';

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** The knob's full path, as every refusal names it. */
export const COMPACT_KNOB_PATH = 'componentConfig.thread.handoff.compact';

/**
 * The trial variables (D2). Dispatch 2 (home-base-13h2s.7.2) launches a
 * forked session with them; here they are only recognised: a session that
 * carries `JUSTIN_SDK_COMPACT_TRIAL` is in scope whatever the knob and the role
 * say. `JUSTIN_SDK_COMPACT_TRIAL_OF` names the original session, when set.
 */
export const COMPACT_TRIAL_ENV = COMPACT_TRIAL_ENV_NAME;
export const COMPACT_TRIAL_OF_ENV = 'JUSTIN_SDK_COMPACT_TRIAL_OF';

/**
 * The guidance's ceiling (D4): under Claude Code's 10,000-character cap on a
 * PreCompact hook's stdout, with room to spare.
 */
export const COMPACT_GUIDANCE_CAP = 9_000;

/** The P0 `--do` question `thread compact` files (D3). */
export const COMPACT_QUESTION = 'Type /compact in this tab (no text needed)';

/** The answer `thread compact --done` records on that question (D5). */
export const COMPACT_ANSWER = 'compacted';

// ---------------------------------------------------------------------------
// The scope resolver (in-scope item 2)
// ---------------------------------------------------------------------------

/** The session bead's labels, or why they could not be read. */
export type RoleRead =
  | {kind: 'read'; labels: readonly string[]}
  | {kind: 'unreadable'; reason: string};

/**
 * Who the compaction code acts for: `off`, `on` (a top-level session with the
 * knob on and a readable session bead, whatever its labels), or a `trial`
 * (D2). Every kind carries its reason in words. Until home-base-5igc3.68.1
 * (2026-12-13) `on` was `mayor` and needed session-role:mayor.
 */
export type CompactScope =
  | {kind: 'off'; reason: string}
  | {kind: 'on'; reason: string}
  | {kind: 'trial'; reason: string; trial: string; trialOf: null | string};

function envText(env: EnvLike, name: string): null | string {
  const value = env[name];
  return value == null || value.trim() === '' ? null : value.trim();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The one scope decision, shared by every caller (and by dispatch 2).
 *
 * Order: a subagent payload is off; the trial variables put a session in
 * scope whatever the knob says; the knob off is off; then the session bead. A
 * bead that cannot be read is OFF, never on, and says so (critical rule 7:
 * "could not read" is not "is in scope"). A readable bead puts the session in
 * scope whatever its labels: since home-base-5igc3.68.1 (epic
 * home-base-5igc3.68 D1) the mayor label is no longer required.
 *
 * The knob and the role (the bead's labels, read only to learn that the bead
 * is readable) are thunks, read in that order and only when needed: with the
 * knob off no session bead is read at all.
 */
export function compactScope(input: {
  /** The hook payload's agent_id; null or absent for a top-level session. */
  agentId?: null | string;
  env: EnvLike;
  knob: () => boolean;
  role: () => RoleRead;
}): CompactScope {
  if (input.agentId != null && input.agentId !== '') {
    return {
      kind: 'off',
      reason: `a subagent (agent_id ${input.agentId}) never compacts its parent`,
    };
  }
  const trial = envText(input.env, COMPACT_TRIAL_ENV);
  if (trial != null) {
    const trialOf = envText(input.env, COMPACT_TRIAL_OF_ENV);
    return {
      kind: 'trial',
      reason: `${COMPACT_TRIAL_ENV} is set${trialOf == null ? '' : ` (a trial of ${trialOf})`}`,
      trial,
      trialOf,
    };
  }
  let knob: boolean;
  try {
    knob = input.knob();
  } catch (error) {
    return {
      kind: 'off',
      reason: `${COMPACT_KNOB_PATH} could not be read (${errorText(error)})`,
    };
  }
  if (!knob) {
    return {kind: 'off', reason: `${COMPACT_KNOB_PATH} is off here`};
  }
  let role: RoleRead;
  try {
    role = input.role();
  } catch (error) {
    role = {kind: 'unreadable', reason: errorText(error)};
  }
  if (role.kind === 'unreadable') {
    return {
      kind: 'off',
      reason: `${COMPACT_KNOB_PATH} is on, but this session's bead could not be read, so it stays off: ${role.reason}`,
    };
  }
  return {
    kind: 'on',
    reason: `${COMPACT_KNOB_PATH} is on and this session's bead was read`,
  };
}

/** The knob as `thread handoff` resolves it: default <- user file <- project file. */
export async function compactKnobOn(input: {
  cwd: string;
  env: EnvLike;
}): Promise<boolean> {
  const {resolveThreadConfig} = await import('./config');
  return resolveThreadConfig({cwd: input.cwd, env: input.env}).handoff.compact;
}

/** One session's bead, as the commands here need it. */
export type SessionLookup =
  | {
      beadId: string;
      checkoutPath: null | string;
      db: string;
      kind: 'found';
      labels: readonly string[];
      notes: null | string;
      sessionId: string;
    }
  | {kind: 'none'; reason: string};

/** The session's bead through the sessions index (selectSession). Sync. */
export function lookUpSession(input: {
  env: EnvLike;
  sessionId: null | string;
}): SessionLookup {
  const selection = selectSession({
    env: input.env,
    selector: null,
    sessionIdOption: input.sessionId,
  });
  if (selection.kind === 'found') {
    const {session} = selection;
    return {
      beadId: session.bead.id,
      checkoutPath: session.checkoutPath ?? null,
      db: session.db,
      kind: 'found',
      labels: session.bead.labels,
      notes: session.bead.notes,
      sessionId: session.sessionId,
    };
  }
  if (selection.kind === 'checkoutMissing') {
    return {
      kind: 'none',
      reason: `this session's beads live in ${selection.checkoutPath}, which no longer exists`,
    };
  }
  return {kind: 'none', reason: selection.reason};
}

/** The role read the hooks use: the session bead's labels, or why not. Sync. */
export function readSessionRole(input: {
  env: EnvLike;
  sessionId: null | string;
}): RoleRead {
  const found = lookUpSession(input);
  return found.kind === 'found'
    ? {kind: 'read', labels: found.labels}
    : {kind: 'unreadable', reason: found.reason};
}

// ---------------------------------------------------------------------------
// The guidance (D8)
// ---------------------------------------------------------------------------

/** templates/compaction/guidance.md, read at run time so it can be edited by hand. */
export function compactGuidanceTemplatePath(): string {
  return resolve(
    import.meta.dirname,
    '..',
    '..',
    'templates',
    'compaction',
    'guidance.md',
  );
}

export function readCompactGuidanceTemplate(
  path: string = compactGuidanceTemplatePath(),
): {ok: false; reason: string} | {ok: true; text: string} {
  try {
    return {ok: true, text: readFileSync(path, 'utf8')};
  } catch (error) {
    return {ok: false, reason: `${path}: ${errorText(error)}`};
  }
}

const NOTE_HEADING =
  'The session saved this note before the compaction. Keep it word for word in the summary, under "7. The current step":';

/**
 * The summary instructions: the guidance, then the saved note when there is
 * one. The total never passes COMPACT_GUIDANCE_CAP: the note is cut first, and
 * the text says so; a template that alone passes the cap is cut too, and says
 * so.
 */
export function buildCompactGuidance(input: {
  note: null | string;
  template: string;
}): string {
  const cap = COMPACT_GUIDANCE_CAP;
  let guidance = input.template.trimEnd();
  const templateCutMarker = (shown: number): string =>
    `\n\n[The guidance was cut at ${shown} of ${guidance.length} characters to stay under ${cap}.]`;
  if (guidance.length > cap) {
    const room = cap - templateCutMarker(cap).length;
    guidance = `${guidance.slice(0, room)}${templateCutMarker(room)}`;
    return guidance.slice(0, cap);
  }
  const note = input.note?.trim() ?? '';
  if (note === '') return guidance;

  const full = `${guidance}\n\n${NOTE_HEADING}\n${note}`;
  if (full.length <= cap) return full;

  const cutMarker = (shown: number): string =>
    `\n[The note was cut at ${shown} of ${note.length} characters to keep these instructions under ${cap}; the session bead's notes hold it whole.]`;
  const prefix = `${guidance}\n\n${NOTE_HEADING}\n`;
  // The marker's own length depends on the number it prints, so measure it
  // with the widest number it can hold.
  const room = cap - prefix.length - cutMarker(note.length).length;
  if (room <= 0) {
    const dropped = `${guidance}\n\n[The session saved a note of ${note.length} characters; it was left out to keep these instructions under ${cap}. The session bead's notes hold it.]`;
    return dropped.length <= cap ? dropped : guidance;
  }
  return `${prefix}${note.slice(0, room)}${cutMarker(room)}`;
}

// ---------------------------------------------------------------------------
// State files
// ---------------------------------------------------------------------------

/** <threads state dir>/compactions/. */
export function compactionsDir(env: EnvLike): string {
  return join(threadsStateDir(env), 'compactions');
}

/** The saved preparation of one session (D3). */
export function preparedStatePath(env: EnvLike, sessionId: string): string {
  return join(compactionsDir(env), `${sessionId}.json`);
}

/** The PreCompact log of one session (D4). */
export function compactHookLogPath(env: EnvLike, sessionId: string): string {
  return join(compactionsDir(env), `${sessionId}.jsonl`);
}

export interface PreparedState {
  /** The question's bead id, or null when none was filed. */
  askId: null | string;
  /** Set by the compact-handoff mod when its compaction did not start (home-base-13h2s.7.9). */
  failedAt?: null | string;
  failure?: null | string;
  note: null | string;
  preparedAt: string;
}

export type PreparedRead =
  | {kind: 'none'}
  | {kind: 'read'; state: PreparedState}
  | {kind: 'unreadable'; reason: string};

export function readPreparedState(path: string): PreparedRead {
  if (!existsSync(path)) return {kind: 'none'};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed == null || typeof parsed !== 'object') {
      return {kind: 'unreadable', reason: `${path} is not a JSON object`};
    }
    const raw = parsed as Record<string, unknown>;
    const text = (value: unknown): null | string =>
      typeof value === 'string' && value !== '' ? value : null;
    const preparedAt = text(raw.preparedAt);
    if (preparedAt == null) {
      return {kind: 'unreadable', reason: `${path} has no preparedAt`};
    }
    return {
      kind: 'read',
      state: {
        askId: text(raw.askId),
        failedAt: text(raw.failedAt),
        failure: text(raw.failure),
        note: text(raw.note),
        preparedAt,
      },
    };
  } catch (error) {
    return {kind: 'unreadable', reason: `${path}: ${errorText(error)}`};
  }
}

function writePreparedState(path: string, state: PreparedState): void {
  mkdirSync(dirname(path), {recursive: true});
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temporary, path);
}

// The transcript's compactions (F1): readCompactBoundaries lives in
// compaction-count.ts since home-base-ej8ag.5.2, so the reconcile and the
// capture hook read the same records without loading this module.

// ---------------------------------------------------------------------------
// After the compaction (D5)
// ---------------------------------------------------------------------------

/**
 * The context session-start adds after a compaction, as factual statements
 * (F7: imperative text there can trip prompt-injection defences). Exported so
 * dispatch 2 can call it from a hook command of its own.
 */
export function afterCompactionContext(input: {
  /** The compaction's number, or null with `numberUnknown` saying why. */
  number: null | number;
  numberUnknown?: null | string;
  transcriptPath: null | string;
  /** When it happened, in words, or null when unknown. */
  when: null | string;
}): string {
  const which =
    input.number == null
      ? `a compaction (its number could not be read: ${input.numberUnknown ?? 'unknown'})`
      : `compaction #${input.number}`;
  const when = input.when == null ? '' : ` at ${input.when}`;
  const transcript =
    input.transcriptPath == null
      ? 'The transcript from before the compaction could not be located'
      : `The transcript from before the compaction is ${input.transcriptPath}`;
  return [
    `This session continued by ${which}${when}.`,
    `\`${sdkRun('thread compact --done')}\` records it and prints the current requests and open questions.`,
    `${transcript}; \`${sdkRun('thread messages <words>')}\` searches Justin's words.`,
  ].join(' ');
}

/** Where `thread handoff` saves a session's block: <threads state dir>/handoffs/<id>.md. */
export function handoffBlockFilePath(env: EnvLike, sessionId: string): string {
  return join(threadsStateDir(env), 'handoffs', `${sessionId}.md`);
}

/** The test-data marker a trial carries (the test-data-marker rule). */
export function trialMarker(trial: string): string {
  return `[TEST_DATA_DELETABLE ${trial} ]`;
}

/**
 * The after-compaction text in a TRIAL copy (D2; home-base-13h2s.7.2 item 1),
 * as factual statements like afterCompactionContext (F7). It names the
 * original's handoff block only when that file exists, and says so when it
 * does not.
 */
export function trialAfterCompactionContext(input: {
  /** The original's block file, or null when the original is not named. */
  handoffBlock: {exists: boolean; path: string} | null;
  transcriptPath: null | string;
  trial: string;
  trialOf: null | string;
}): string {
  const marker = trialMarker(input.trial);
  const sentences = [
    input.trialOf == null
      ? `This session is a compaction trial copy ${marker}; ${COMPACT_TRIAL_OF_ENV} is not set, so the original session is not named.`
      : `This session is a compaction trial copy of session ${input.trialOf} ${marker}.`,
    'It runs in plan mode, so nothing it plans is carried out.',
  ];
  if (input.handoffBlock != null) {
    sentences.push(
      input.handoffBlock.exists
        ? `The handoff block the original session wrote is ${input.handoffBlock.path}.`
        : `The original session has no handoff block file: ${input.handoffBlock.path} does not exist.`,
    );
  }
  sentences.push(
    input.transcriptPath == null
      ? 'The transcript from before the compaction could not be located.'
      : `The transcript from before the compaction is ${input.transcriptPath}.`,
  );
  return sentences.join(' ');
}

async function whenInWords(
  iso: string,
  timeZone: string | undefined,
): Promise<null | string> {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const {absoluteWhen} = await import('./part-one');
  return absoluteWhen(at, timeZone);
}

/** What recordCompactionStart did, for session-start to show. */
export interface CompactionStartRecorded {
  /** One ⚠️ line for Justin when the line could not be written; else null. */
  forJustin: null | string;
  /**
   * What happened, for tests and the hook's own record. `skipped`: the
   * payload names a subagent (home-base-ej8ag.5.2 I9), so nothing was counted.
   */
  kind: 'appended' | 'failed' | 'off' | 'skipped';
}

/** What a payload says about who compacted, as recordCompactionStart keeps it. */
function compactionSeenOf(payload: object): CompactionSeen {
  const raw = payload as {
    agent_id?: unknown;
    agent_type?: unknown;
    transcript_path?: unknown;
  };
  return {
    ...(typeof raw.agent_id === 'string' ? {agentId: raw.agent_id} : {}),
    ...(typeof raw.agent_type === 'string' ? {agentType: raw.agent_type} : {}),
    payloadKeys: Object.keys(payload).sort(),
    ...(typeof raw.transcript_path === 'string'
      ? {transcriptPath: raw.transcript_path}
      : {}),
  };
}

/**
 * home-base-ej8ag.5 I1, I2: session-start on source `compact` appends one line
 * to `<threads state dir>/compactions/<session id>.starts.jsonl`, whatever the
 * session's role and whatever started the compaction. The switch off, a trial
 * copy or no usable session id: nothing is written. It writes no bead (I4):
 * the capture child and `thread compact --done` move the number.
 *
 * home-base-ej8ag.5.2 I9, the cheap first line: a payload with a non-empty
 * `agent_id`, or a `transcript_path` under `/subagents/`, is a subagent's
 * compaction (a subagent shares its parent's session id). It appends nothing
 * to the starts file and one line to `<sid>.starts-skipped.jsonl` instead.
 * Each line says what the payload carried, so the next real subagent
 * compaction shows which field, if any, identifies it. Unverified by design:
 * the reconcile's main-transcript check (I9) is the one that must hold.
 *
 * Never throws: a failure is one ⚠️ line for Justin, never a blocked start.
 */
export async function recordCompactionStart(input: {
  cwd: string;
  env: EnvLike;
  now?: Date;
  payload: {
    agent_id?: unknown;
    agent_type?: unknown;
    session_id?: unknown;
    source?: unknown;
    transcript_path?: unknown;
  } | null;
  /** Tests inject the switch. */
  readKnob?: () => boolean;
}): Promise<CompactionStartRecorded> {
  const off: CompactionStartRecorded = {
    forJustin: null,
    kind: 'off',
  };
  try {
    if (input.payload?.source !== 'compact') return off;
    if (envText(input.env, COMPACT_TRIAL_ENV) != null) return off;
    const sessionId = usableSessionId(input.payload.session_id);
    if (sessionId == null) return off;
    const knob =
      input.readKnob != null
        ? input.readKnob()
        : await compactKnobOn({cwd: input.cwd, env: input.env});
    if (!knob) return off;
    const seen = compactionSeenOf(input.payload);
    if (subagentCompactionReason(seen) != null) {
      try {
        appendCompactionStart(
          compactionSkippedPath(input.env, sessionId),
          input.now ?? new Date(),
          seen,
        );
      } catch (error) {
        return {
          forJustin: `⚠️ compaction: a subagent's compaction was not counted, as intended, but the record of what its payload carried was not written: ${errorText(error)}`,
          kind: 'skipped',
        };
      }
      return {forJustin: null, kind: 'skipped'};
    }
    appendCompactionStart(
      compactionStartsPath(input.env, sessionId),
      input.now ?? new Date(),
      seen,
    );
    return {forJustin: null, kind: 'appended'};
  } catch (error) {
    return {
      forJustin: `⚠️ compaction: this compaction was not counted, so the session's number stays where it is: ${errorText(error)}`,
      kind: 'failed',
    };
  }
}

/** What session-start adds: Claude's context and, on failure, Justin's line. */
export interface CompactSessionStartAddition {
  forClaude: null | string;
  forJustin: null | string;
}

const NOTHING: CompactSessionStartAddition = {forClaude: null, forJustin: null};

/**
 * session-start's part (in-scope item 7). Only for source `compact` and an
 * `on` scope (any top-level session with the knob on and a readable bead);
 * everything else returns nothing, so session-start's output is byte for byte
 * what it was.
 */
export async function compactSessionStartAddition(input: {
  cwd: string;
  env: EnvLike;
  payload: {
    agent_id?: unknown;
    session_id?: unknown;
    source?: unknown;
    transcript_path?: unknown;
  } | null;
  /** Tests inject these. */
  readKnob?: () => boolean;
  readRole?: () => RoleRead;
  timeZone?: string;
}): Promise<CompactSessionStartAddition> {
  const payload = input.payload;
  if (payload?.source !== 'compact') return NOTHING;
  const sessionId =
    typeof payload.session_id === 'string' ? payload.session_id : null;
  let knob: boolean | null = null;
  if (input.readKnob == null) {
    try {
      knob = await compactKnobOn({cwd: input.cwd, env: input.env});
    } catch {
      knob = false;
    }
  }
  const scope = compactScope({
    agentId: typeof payload.agent_id === 'string' ? payload.agent_id : null,
    // The trial gets its own text from dispatch 2's hook; here only `on`.
    env: {...input.env, [COMPACT_TRIAL_ENV]: undefined},
    knob: input.readKnob ?? (() => knob === true),
    role:
      input.readRole ?? (() => readSessionRole({env: input.env, sessionId})),
  });
  if (scope.kind !== 'on') return NOTHING;

  const transcriptPath =
    typeof payload.transcript_path === 'string' &&
    payload.transcript_path !== ''
      ? payload.transcript_path
      : null;
  if (transcriptPath == null) {
    return {
      forClaude: afterCompactionContext({
        number: null,
        numberUnknown: 'the hook payload names no transcript',
        transcriptPath: null,
        when: null,
      }),
      forJustin: null,
    };
  }
  const read = readCompactBoundaries(transcriptPath);
  if (read.kind === 'unreadable') {
    return {
      forClaude: afterCompactionContext({
        number: null,
        numberUnknown: read.reason,
        transcriptPath,
        when: null,
      }),
      forJustin: `⚠️ compaction: the transcript could not be read, so the compaction's number is unknown: ${read.reason}`,
    };
  }
  const last = read.boundaries.at(-1) ?? null;
  const when =
    last?.at == null ? null : await whenInWords(last.at, input.timeZone);
  return {
    forClaude: afterCompactionContext({
      number: read.boundaries.length === 0 ? null : read.boundaries.length,
      numberUnknown:
        read.boundaries.length === 0
          ? 'the transcript holds no compact_boundary record yet'
          : null,
      transcriptPath,
      when,
    }),
    forJustin: null,
  };
}

/** What `thread compact-context --hook` emits, or null for nothing. */
export interface CompactContextMessage {
  event: 'SessionStart';
  forClaude: string;
  forJustin: null | string;
}

/**
 * `thread compact-context --hook` (home-base-13h2s.7.2 item 2): a SessionStart
 * hook for a settings file that does not run session-start, such as the
 * trial's. On source `compact` it returns what session-start's compaction
 * branch adds for a session in scope (compactSessionStartAddition), or the trial
 * text in a TRIAL; the CLI hands it to emitHookOutput. Anything else, and any
 * thrown error, returns null: the hook prints nothing. The CLI exits 0 on
 * every path. It writes nothing.
 */
export async function runCompactContextHook(input: {
  cwd?: string;
  env?: EnvLike;
  /** Tests inject these; production reads the config and the session bead. */
  fileExists?: (path: string) => boolean;
  readKnob?: () => boolean;
  readRole?: () => RoleRead;
  stdin: string;
  timeZone?: string;
}): Promise<CompactContextMessage | null> {
  try {
    const env = input.env ?? process.env;
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.stdin);
    } catch {
      return null;
    }
    if (parsed == null || typeof parsed !== 'object') return null;
    const payload = parsed as {
      agent_id?: unknown;
      cwd?: unknown;
      session_id?: unknown;
      source?: unknown;
      transcript_path?: unknown;
    };
    if (payload.source !== 'compact') return null;
    const text = (value: unknown): null | string =>
      typeof value === 'string' && value !== '' ? value : null;
    const cwd = text(payload.cwd) ?? input.cwd ?? process.cwd();
    const sessionId = text(payload.session_id);

    // The knob is read only when the trial variables are absent: a trial
    // never needs it (D2).
    let knob = false;
    if (input.readKnob == null && envText(env, COMPACT_TRIAL_ENV) == null) {
      knob = await compactKnobOn({cwd, env});
    }
    const knobThunk = input.readKnob ?? (() => knob);
    let role: null | RoleRead = null;
    const roleThunk = (): RoleRead => {
      role ??= input.readRole?.() ?? readSessionRole({env, sessionId});
      return role;
    };
    const scope = compactScope({
      agentId: text(payload.agent_id),
      env,
      knob: knobThunk,
      role: roleThunk,
    });
    if (scope.kind === 'off') return null;

    if (scope.kind === 'trial') {
      const exists = input.fileExists ?? existsSync;
      const blockPath =
        scope.trialOf == null ? null : handoffBlockFilePath(env, scope.trialOf);
      return {
        event: 'SessionStart',
        forClaude: trialAfterCompactionContext({
          handoffBlock:
            blockPath == null
              ? null
              : {exists: exists(blockPath), path: blockPath},
          transcriptPath: text(payload.transcript_path),
          trial: scope.trial,
          trialOf: scope.trialOf,
        }),
        forJustin: null,
      };
    }

    // ON: exactly session-start's addition, with the knob and role already
    // read above.
    const added = await compactSessionStartAddition({
      cwd,
      env,
      payload,
      readKnob: knobThunk,
      readRole: roleThunk,
      ...(input.timeZone == null ? {} : {timeZone: input.timeZone}),
    });
    if (added.forClaude == null && added.forJustin == null) return null;
    return {
      event: 'SessionStart',
      forClaude: added.forClaude ?? '',
      forJustin: added.forJustin,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// DURING: the PreCompact handler (D4)
// ---------------------------------------------------------------------------

function parsePayload(stdin: string): {
  agentId: null | string;
  /** The text typed after /compact, or the compact-handoff mod's instructions. */
  customInstructions: null | string;
  cwd: null | string;
  hadCustomInstructions: boolean;
  sessionId: null | string;
  trigger: null | string;
} | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdin);
  } catch {
    return null;
  }
  if (parsed == null || typeof parsed !== 'object') return null;
  const raw = parsed as Record<string, unknown>;
  const text = (value: unknown): null | string =>
    typeof value === 'string' && value !== '' ? value : null;
  return {
    agentId: text(raw.agent_id),
    customInstructions: text(raw.custom_instructions),
    cwd: text(raw.cwd),
    hadCustomInstructions: text(raw.custom_instructions) != null,
    sessionId: text(raw.session_id),
    trigger: text(raw.trigger),
  };
}

export interface CompactHookResult {
  exitCode: 0;
  stderr: string;
  /** Plain text, never JSON (F6): Claude Code takes it as the summary instructions. */
  stdout: string;
}

/**
 * `thread compact-guidance --hook`. In scope it prints the guidance plus the
 * saved note as PLAIN stdout. This is deliberately NOT emitHookOutput: a
 * PreCompact hook's stdout is the summary instructions themselves, not
 * additionalContext, and Claude Code discards its systemMessage (F6), so the
 * hook-output helper's JSON and mirror have no place here. Out of scope it
 * prints nothing. EVERY path exits 0: exit 2 would block the compaction, and a
 * thrown error prints nothing.
 */
export async function runCompactGuidanceHook(input: {
  cwd?: string;
  env?: EnvLike;
  now?: Date;
  /** Tests inject these; production reads the config and the session bead. */
  readKnob?: () => boolean;
  readRole?: () => RoleRead;
  stdin: string;
  templatePath?: string;
}): Promise<CompactHookResult> {
  const silent: CompactHookResult = {exitCode: 0, stderr: '', stdout: ''};
  try {
    const env = input.env ?? process.env;
    const payload = parsePayload(input.stdin);
    if (payload == null) return silent;
    const cwd = payload.cwd ?? input.cwd ?? process.cwd();
    let knob = false;
    if (input.readKnob == null && envText(env, COMPACT_TRIAL_ENV) == null) {
      knob = await compactKnobOn({cwd, env});
    }
    const scope = compactScope({
      agentId: payload.agentId,
      env,
      knob: input.readKnob ?? (() => knob),
      role:
        input.readRole ??
        (() => readSessionRole({env, sessionId: payload.sessionId})),
    });
    if (scope.kind === 'off') return silent;
    if (payload.sessionId == null) {
      return {...silent, stderr: 'compact-guidance: no session_id\n'};
    }

    const template = readCompactGuidanceTemplate(input.templatePath);
    if (!template.ok) {
      return {
        ...silent,
        stderr: `compact-guidance: the guidance template could not be read, so Claude Code writes its default summary: ${template.reason}\n`,
      };
    }
    const prepared = readPreparedState(
      preparedStatePath(env, payload.sessionId),
    );
    const guidance = buildCompactGuidance({
      note: prepared.kind === 'read' ? prepared.state.note : null,
      template: template.text,
    });
    // home-base-13h2s.7.11: a compaction the compact-handoff mod starts passes
    // this same guidance as its instructions, and Claude Code hands them to
    // this hook as custom_instructions. Printing it again would give the
    // summarizer the guidance twice, so the hook prints nothing then.
    const alreadyGiven = payload.customInstructions?.trim() === guidance.trim();

    const problems: string[] = [];
    if (prepared.kind === 'unreadable') {
      problems.push(`the saved note could not be read: ${prepared.reason}`);
    }
    try {
      const log = compactHookLogPath(env, payload.sessionId);
      mkdirSync(dirname(log), {recursive: true});
      appendFileSync(
        log,
        `${JSON.stringify({
          at: (input.now ?? new Date()).toISOString(),
          hadCustomInstructions: payload.hadCustomInstructions,
          ...(alreadyGiven ? {customInstructionsAreTheGuidance: true} : {}),
          trigger: payload.trigger,
          // A trial's line is test data and says so (home-base-13h2s.7.2;
          // the test-data-marker rule). Any other session's line is unchanged.
          ...(scope.kind === 'trial'
            ? {testData: trialMarker(scope.trial), trialOf: scope.trialOf}
            : {}),
        })}\n`,
      );
    } catch (error) {
      problems.push(`the log line was not written: ${errorText(error)}`);
    }
    return {
      exitCode: 0,
      stderr: problems.map((p) => `compact-guidance: ${p}\n`).join(''),
      stdout: alreadyGiven ? '' : `${guidance}\n`,
    };
  } catch {
    return silent;
  }
}

// ---------------------------------------------------------------------------
// BEFORE and AFTER: `thread compact` and `thread compact --done`
// ---------------------------------------------------------------------------

type Result = {ok: false; reason: string} | {ok: true};

/** The writes and reads the command makes, injectable for tests. */
export interface CompactDeps {
  answerQuestion(input: {
    askId: string;
    cwd: string;
    env: EnvLike;
    sessionId: string;
  }): Promise<Result>;
  appendBeadNote(input: {
    beadId: string;
    db: string;
    env: EnvLike;
    existing: null | string;
    now: Date;
    text: string;
  }): Promise<Result>;
  buildBlock(input: {
    cwd: string;
    env: EnvLike;
    note: null | string;
    now: Date;
    sessionBeadId: string;
    sessionId: string;
  }): Promise<{ok: false; reason: string} | {ok: true; text: string}>;
  fileQuestion(input: {
    context: string[];
    cwd: string;
    env: EnvLike;
    sessionId: string;
  }): Promise<
    {id: string; ok: true; shortId: null | string} | {ok: false; reason: string}
  >;
  findTranscriptPath(input: {
    env: EnvLike;
    sessionId: string;
  }): {kind: 'found'; path: string} | {kind: 'missing'; reason: string};
  knob(input: {cwd: string; env: EnvLike}): Promise<boolean>;
  lookUpSession(input: {env: EnvLike; sessionId: null | string}): SessionLookup;
  /**
   * home-base-ej8ag.5 I4: count this session's compactions into its number.
   * Default: session-handoff's reconcileCompactionIteration, loaded lazily.
   */
  reconcileIteration?: (input: {
    beadId: string;
    db: string;
    env: EnvLike;
    labels: readonly string[];
    sessionId: string;
    /** The main transcript `--done` found, or null (home-base-ej8ag.5.2 I9). */
    transcriptPath: null | string;
  }) => Promise<CompactionIterationReconcile>;
}

export const realCompactDeps: CompactDeps = {
  async answerQuestion(input) {
    const {answerSessionQuestions} = await import('./session-answer');
    const outcome = await answerSessionQuestions({
      ask: input.askId,
      cwd: input.cwd,
      env: input.env,
      selector: null,
      sessionId: input.sessionId,
      text: COMPACT_ANSWER,
    });
    if (outcome.kind === 'answeredOne') return {ok: true};
    return {
      ok: false,
      reason:
        'reason' in outcome && typeof outcome.reason === 'string'
          ? outcome.reason
          : `the answer came back as ${outcome.kind}`,
    };
  },
  async appendBeadNote(input) {
    const {brUpdate, describeBrFailed} = await import('../beads/br');
    const {appendNote} = await import('./session-marks');
    const written = brUpdate({db: input.db, env: input.env}, input.beadId, {
      notes: appendNote(input.existing, input.text, input.now),
    });
    return written.kind === 'failed'
      ? {ok: false, reason: describeBrFailed(written)}
      : {ok: true};
  },
  async buildBlock(input) {
    const {handoffBlock} = await import('./session-handoff');
    const block = await handoffBlock(input);
    return block.ok ? {ok: true, text: block.text} : block;
  },
  async fileQuestion(input) {
    const {fileAsk} = await import('./ask');
    const outcome = await fileAsk({
      approve: false,
      context: input.context,
      cwd: input.cwd,
      default: null,
      do: true,
      env: input.env,
      header: 'Compact',
      options: [],
      priority: '0',
      question: COMPACT_QUESTION,
      recommend: null,
      sessionId: input.sessionId,
      to: null,
    });
    if (outcome.kind === 'filed') {
      return {id: outcome.id, ok: true, shortId: outcome.shortId};
    }
    return {
      ok: false,
      reason:
        'reason' in outcome
          ? outcome.reason
          : `the question was not filed (${outcome.kind})`,
    };
  },
  findTranscriptPath(input) {
    const found = findTranscript(input.sessionId, input.env);
    if (found.status === 'found') return {kind: 'found', path: found.path};
    return {
      kind: 'missing',
      reason:
        found.status === 'failed'
          ? found.error
          : `no ${input.sessionId}.jsonl under ${found.searched}`,
    };
  },
  knob: compactKnobOn,
  lookUpSession,
  reconcileIteration: async (input) => {
    const {reconcileCompactionIteration} = await import('./session-handoff');
    return reconcileCompactionIteration({...input, enabled: true});
  },
};

/** home-base-ej8ag.5: what `--done` says about the session's number. */
export function iterationLine(
  reconciled: CompactionIterationReconcile,
  labels: readonly string[],
): string {
  // home-base-ej8ag.5.2 I9: starts lines the main transcript does not back.
  const unbacked =
    reconciled.kind !== 'bumped' && reconciled.kind !== 'current'
      ? ''
      : reconciled.unbacked == null || reconciled.unbacked === 0
        ? ''
        : ` ${reconciled.unbacked} recorded compaction(s) are not in this session's main transcript (a subagent's), so they do not count.`;
  switch (reconciled.kind) {
    case 'bumped':
      return `Iteration: this session is now ${handoffNumberText(reconciled.number)} (compaction ${reconciled.count} counted: ${reconciled.detail}).${unbacked}`;
    case 'current': {
      const stamped = stampedHandoffNumber(labels);
      const number =
        stamped.kind === 'number'
          ? handoffNumberText(stamped.number)
          : stamped.kind === 'none'
            ? 'unnumbered (a first session)'
            : handoffNumberText('unknown');
      if (reconciled.count > 0) {
        return `Iteration: this session is ${number}; its ${reconciled.count} compaction(s) are already counted.${unbacked}`;
      }
      return unbacked === ''
        ? `Iteration: this session is ${number}; session-start recorded no compaction for it, so nothing was counted.`
        : `Iteration: this session is ${number}; no compaction of this session is counted.${unbacked}`;
    }
    case 'off':
      return `Iteration: not counted: ${reconciled.reason}.`;
    case 'unknown':
      return `Iteration: unknown, nothing written: ${reconciled.detail}.`;
    case 'failed':
      return `Iteration: ⚠️ not counted yet (the next capture tries again): ${reconciled.detail}.`;
  }
}

export interface CompactCommandResult {
  exitCode: 0 | 1 | 2;
  stderr: string;
  stdout: string;
}

/** Bare `thread compact` since home-base-13h2s.7.9: the agent runs thread handoff. */
export const FOLDED_INTO_HANDOFF = `thread compact: refused, nothing was written: a compaction is now a way \`thread handoff\` hands off. Run \`${SDK_HANDOFF_CALL} --note "<one line>"\` bare, from the repository root; with ${COMPACT_KNOB_PATH} on it hands off by compaction in this tab, in every session whose bead can be read. \`thread compact --done\` stays: it is the step after the compaction.\n`;

/**
 * What a read or write the Claude Code sandbox refused says (home-base-13h2s.7.12).
 * Live run 20261202T071108Z: a sandboxed `--done` could not read the main
 * beads database ("SQLITE_PROTOCOL: locking protocol"); the sandbox's other
 * refusals read EPERM or "Operation not permitted".
 */
const SANDBOX_REFUSAL = /SQLITE_PROTOCOL|\bEPERM\b|operation not permitted/iu;

/** The sentence `--done` ends a refusal or failure with when the sandbox looks like the cause. */
export const SANDBOX_RETRY_HINT =
  'This looks like the Claude Code sandbox: run the same command again with the sandbox off.';

/** Whether a reason names one of the sandbox's refusals. */
export function looksLikeSandboxRefusal(text: string): boolean {
  return SANDBOX_REFUSAL.test(text);
}

function refused(reason: string): CompactCommandResult {
  const hint = looksLikeSandboxRefusal(reason) ? ` ${SANDBOX_RETRY_HINT}` : '';
  return {
    exitCode: 2,
    stderr: `thread compact: refused, nothing was written: ${reason}. The switch is ${COMPACT_KNOB_PATH} (default false); without it, hand off with \`thread handoff\`.${hint}\n`,
    stdout: '',
  };
}

/** `--done`'s stderr: one line per failure, then the sandbox hint when one names it. */
function doneFailureText(failures: readonly string[]): string {
  const lines = failures
    .map((f) => `thread compact --done: ⚠️ ${f}\n`)
    .join('');
  return failures.some(looksLikeSandboxRefusal)
    ? `${lines}thread compact --done: ${SANDBOX_RETRY_HINT}\n`
    : lines;
}

/** The refusal in a trial copy (F4): it names the trial, not the knob. */
export const TRIAL_REFUSAL =
  'a compaction trial copy does not run thread compact';

function refusedInTrial(trial: string): CompactCommandResult {
  return {
    exitCode: 2,
    stderr: `thread compact: refused, nothing was written: ${TRIAL_REFUSAL} (${COMPACT_TRIAL_ENV}=${trial} is set). A trial writes nothing to beads and files no question.\n`,
    stdout: '',
  };
}

async function compactDone(input: {
  cwd: string;
  deps: CompactDeps;
  env: EnvLike;
  now: Date;
  session: Extract<SessionLookup, {kind: 'found'}>;
}): Promise<CompactCommandResult> {
  const {cwd, deps, env, now, session} = input;
  const failures: string[] = [];
  const lines: string[] = [];

  const statePath = preparedStatePath(env, session.sessionId);
  const prepared = readPreparedState(statePath);
  if (prepared.kind === 'unreadable') {
    failures.push(
      `the saved preparation could not be read: ${prepared.reason}`,
    );
  }
  const state = prepared.kind === 'read' ? prepared.state : null;

  // N and the trigger, from the transcript's compact_boundary records (F1).
  const transcript = deps.findTranscriptPath({
    env,
    sessionId: session.sessionId,
  });
  let number: null | number = null;
  let trigger: null | string = null;
  let lastAt: null | string = null;
  if (transcript.kind === 'missing') {
    failures.push(`the transcript was not found: ${transcript.reason}`);
  } else {
    const read = readCompactBoundaries(transcript.path);
    if (read.kind === 'unreadable') {
      failures.push(`the transcript could not be read: ${read.reason}`);
    } else if (read.boundaries.length === 0) {
      failures.push('the transcript holds no compaction yet');
    } else {
      number = read.boundaries.length;
      trigger = read.boundaries.at(-1)?.trigger ?? null;
      lastAt = read.boundaries.at(-1)?.at ?? null;
    }
  }
  const which = `#${number ?? '?'} (${trigger ?? 'trigger unknown'})`;

  // home-base-13h2s.7.9: the compact-handoff mod said its compaction did not
  // start, and no compaction came after the request. Ask Justin to type
  // /compact (once), keep the request, record nothing as continued.
  const compactedSince =
    state != null &&
    lastAt != null &&
    Date.parse(lastAt) > Date.parse(state.preparedAt);
  if (state?.failedAt != null && !compactedSince) {
    const reason = `the compact-handoff mod could not start it: ${state.failure ?? 'no reason recorded'}`;
    if (state.askId != null) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: `🗜️ **NOT COMPACTED YET** — ${reason}. Question ${state.askId} already asks Justin to type /compact in this tab. End your turn; after he does, run this again.\n`,
      };
    }
    const asked = await deps.fileQuestion({
      context: [
        `Why: ${reason}.`,
        'Step 1: Type `/compact` in this tab, with no text after it.',
        'Step 2: After the compaction, send any message (for example `continue`).',
      ],
      cwd,
      env,
      sessionId: session.sessionId,
    });
    if (!asked.ok) {
      return {
        exitCode: 1,
        stderr: doneFailureText([
          `${reason}, and the question asking Justin to type /compact was NOT filed: ${asked.reason}`,
        ]),
        stdout: '',
      };
    }
    try {
      writePreparedState(statePath, {...state, askId: asked.id});
    } catch (error) {
      failures.push(
        `${statePath} was not updated with ${asked.id}: ${errorText(error)}`,
      );
    }
    return {
      exitCode: failures.length > 0 ? 1 : 0,
      stderr: doneFailureText(failures),
      stdout: `🗜️ **NOT COMPACTED** — ${reason}. Question ${asked.shortId ?? asked.id} asks Justin to type /compact in this tab. End your turn now with your report; after the compaction, run this again.\n`,
    };
  }

  if (state?.askId != null) {
    const answered = await deps.answerQuestion({
      askId: state.askId,
      cwd,
      env,
      sessionId: session.sessionId,
    });
    if (answered.ok) {
      lines.push(
        `Answered ${state.askId} ("${COMPACT_QUESTION}") with "${COMPACT_ANSWER}".`,
      );
    } else {
      failures.push(`${state.askId} was not answered: ${answered.reason}`);
    }
  } else if (prepared.kind === 'none') {
    lines.push(
      'No question was pending: this compaction was not prepared with `thread compact` (an automatic one, or /compact typed without it).',
    );
  }

  const noted = await deps.appendBeadNote({
    beadId: session.beadId,
    db: session.db,
    env,
    existing: session.notes,
    now,
    text: `continued by compaction ${which}`,
  });
  // home-base-13h2s.7.13: stdout says "Recorded" only when the note was
  // written (critical rule 7: a failed write never reads as a done one). The
  // header stays: the compaction itself did happen; only its record failed.
  if (noted.ok) {
    lines.push(
      `Recorded on ${session.beadId}: continued by compaction ${which}.`,
    );
  } else {
    failures.push(`the session bead's note was not written: ${noted.reason}`);
    lines.push(
      `⚠️ NOT recorded on ${session.beadId}: the note "continued by compaction ${which}" was not written (the error is on stderr), and this command exits 1.`,
    );
  }

  // home-base-ej8ag.5 I4: the capture child may have counted it already;
  // either way the line names the number. A failure is the line, never a
  // failed --done: the next capture retries it.
  try {
    const reconcile =
      deps.reconcileIteration ?? realCompactDeps.reconcileIteration;
    if (reconcile != null) {
      const reconciled = await reconcile({
        beadId: session.beadId,
        db: session.db,
        env,
        labels: session.labels,
        sessionId: session.sessionId,
        transcriptPath: transcript.kind === 'found' ? transcript.path : null,
      });
      lines.push(iterationLine(reconciled, session.labels));
    }
  } catch (error) {
    lines.push(
      `Iteration: ⚠️ not counted yet (the next capture tries again): ${errorText(error)}.`,
    );
  }

  const block = await deps.buildBlock({
    cwd,
    env,
    note: state?.note ?? null,
    now,
    sessionBeadId: session.beadId,
    sessionId: session.sessionId,
  });
  if (!block.ok) failures.push(block.reason);

  if (failures.length === 0 && prepared.kind === 'read') {
    try {
      rmSync(statePath, {force: true});
    } catch (error) {
      failures.push(`${statePath} was not removed: ${errorText(error)}`);
    }
  }

  const stdout = [
    `🗜️ **CONTINUED BY COMPACTION ${which}**`,
    lines.join('\n'),
    `**Saved note:** ${state?.note ?? 'none'}`,
    block.ok ? block.text : '⚠️ The handoff block could not be built.',
  ].join('\n\n');
  return {
    exitCode: failures.length > 0 ? 1 : 0,
    stderr: doneFailureText(failures),
    stdout: `${stdout}\n`,
  };
}

/**
 * `thread compact --done` (bare `thread compact` refuses: folded into thread
 * handoff, home-base-13h2s.7.9). Returns what to print; the CLI prints it.
 * Exit 2 means nothing was written.
 */
export async function runThreadCompact(input: {
  cwd?: string;
  deps?: CompactDeps;
  done: boolean;
  env?: EnvLike;
  note: null | string;
  now?: Date;
  sessionId: null | string;
}): Promise<CompactCommandResult> {
  const env = input.env ?? process.env;
  const cwd = input.cwd ?? process.cwd();
  const now = input.now ?? new Date();
  const deps = input.deps ?? realCompactDeps;

  // home-base-13h2s.7.9 (D3c): the step before is folded into thread handoff.
  if (!input.done)
    return {exitCode: 2, stderr: FOLDED_INTO_HANDOFF, stdout: ''};

  const sid = sessionIdFrom(input.sessionId, env);
  if (!sid.ok) return refused(sid.reason);

  // home-base-13h2s.7.2 F4: a trial copy (D2) is in scope for the hooks, but it
  // must never file a question or write a bead, so the command refuses by name.
  const trial = envText(env, COMPACT_TRIAL_ENV);
  if (trial != null) return refusedInTrial(trial);

  let knob = false;
  try {
    knob = await deps.knob({cwd, env});
  } catch (error) {
    return refused(
      `${COMPACT_KNOB_PATH} could not be read: ${errorText(error)}`,
    );
  }
  // Read once, by the role thunk when the scope needs it, else after it.
  const looked: {session: null | SessionLookup} = {session: null};
  const lookUp = (): SessionLookup => {
    looked.session ??= deps.lookUpSession({env, sessionId: sid.id});
    return looked.session;
  };
  const scope = compactScope({
    env,
    knob: () => knob,
    role: () => {
      const session = lookUp();
      return session.kind === 'found'
        ? {kind: 'read', labels: session.labels}
        : {kind: 'unreadable', reason: session.reason};
    },
  });
  if (scope.kind === 'off') return refused(scope.reason);
  const found = lookUp();
  if (found.kind !== 'found') {
    return refused(`this session has no session bead: ${found.reason}`);
  }

  return await compactDone({cwd, deps, env, now, session: found});
}
