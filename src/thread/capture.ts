/**
 * `justin-sdk thread capture` — record every prompt and every Claude yield, at
 * every turn, whether or not a status report is ever written (home-base-k0b8n.9,
 * decision K10).
 *
 * Justin, 2026-09-23: "regardless of whether the agent ever files the formal
 * status report I still want the thread tooling to capture whatever claude's
 * yield message is to me … by default all user messages and all claude yield
 * messages are captured by the tooling, and therefore the threads tooling should
 * (hopefully) always be up to date."
 *
 * ONE COMMAND, TWO HOOKS: `UserPromptSubmit` (payload `prompt`) and `Stop`
 * (payload `last_assistant_message` — the transcript LAGS the in-memory turn,
 * see stop-check.ts's header, so the yield comes from the payload). Each run:
 *
 *  (a) SKIPS a subagent (`agent_id`), a `claude -p` run, an empty message, and
 *      any repo where `componentConfig.thread.enabled && .capture` is false.
 *  (b) APPENDS one line to `<stateDir>/messages/<sessionId>.jsonl`,
 *      synchronously (message-log.ts). That is the whole cost a turn pays.
 *  (c) SPAWNS a DETACHED child (`thread capture --apply <sessionId>`) that
 *      finds or creates the thread bead and merges the log's TAIL into its
 *      metadata, serialised per session by a lock + dirty stamp.
 *  (d) The child COMMITS the threads repo and never pushes (K10 d).
 *
 * THE HOOK NEVER BLOCKS AND NEVER SPEAKS. Exit 0 on every path, including a
 * thrown one. Nothing on stdout, ever: a UserPromptSubmit hook's stdout is
 * injected into the model's context, and a capture that talked to the model on
 * every prompt would be a worse bug than one that captured nothing. Failures go
 * to stderr (the hook) or to `<stateDir>/capture.jsonl` (the child, whose stdio
 * is ignored).
 *
 * WHY NOT INSIDE stop-check (K10 anti-decision 1): stop-check is gated on
 * `enforce` and promises it never writes; capture is default-on and always
 * writes. One process with two contracts is how a knob-off guarantee erodes.
 */

import type {BdContext, BdFailure, BdIssue} from './bd';
import type {ChainNamer} from './chain-names';
import type {CmuxRunner} from './cmux';
import type {CommitOutcome} from './commit';
import type {ThreadSessionLineForm} from './defaults';
import type {
  AutoPickupInput,
  CapturePickupOutcome,
} from './handoff-auto-pickup';
import type {ChainReaders} from './handoff-chain';
import type {AppendOutcome, MessageLine} from './message-log';
import type {EnvLike} from './paths';

import {spawn} from 'child_process';
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import {fileURLToPath} from 'url';

import {brUpdate, describeBrFailed} from '../beads/br';
import {silencedChildEnv} from '../health-notices';
import {emitHookOutput} from '../hook-output';
import {
  captureDirtyPath,
  captureLockPath,
  captureLocksDir,
  captureRunLogPath,
  captureSeedStampPath,
  messageLogPath,
} from './archive';
import {
  bdContext,
  describeBdFailure,
  findThreadBySession,
  mergeMetadata,
  setThreadInProgress,
} from './bd';
import {readCaptureLockHolder} from './capture-lock';
// Its registry module is already in the hook's graph, through session-handoff.
import {chainNameBirth} from './chain-name-birth';
import {commitThreadsRepo} from './commit';
import {
  compactionStartsPath,
  countedCompactions,
  newestStartIsRecent,
  readCompactionStarts,
} from './compaction-count';
import {resolveThreadConfig} from './config';
// Already in the hook's import graph through ./archive, so static costs nothing.
import {findTranscript} from './facts';
import {handoffNumberOf} from './handoff-number';
import {
  appendMessageLine,
  capturedAssistantText,
  capturedUserText,
  isSafeSessionId,
  readMessageLog,
  syncMessageLogFromTurns,
} from './message-log';
import {probeErrorMessage} from './paths';
import {ownerOf, sessionPrivacy} from './privacy';
import {
  AUTO_TITLE_LABEL,
  cmuxLabelRefresh,
  ensureSessionBead,
  type SessionBeadOutcome,
} from './session-bead';
// Already in the hook's import graph through ./workspace-name-session.
import {
  type ChainNameHeal,
  type CompactionIterationReconcile,
  effectiveCompactions,
  type HandoffNumberHeal,
  healChainName,
  healHandoffNumber,
  realHandoffNumberReaders,
  reconcileCompactionIteration,
} from './session-handoff';
import {sessionContextLine} from './session-line';
import {sessionMarksOf, sessionName} from './session-name';
import {
  type StatusFileOutcome,
  writeStatusForSession,
} from './session-status-file';
import {describeTabTitle, type TabTitleOutcome} from './tab-title';
import {
  buildResumeCommand,
  extractTranscriptTurns,
  type TranscriptTurns,
} from './transcript-messages';
import {
  describeWorkspaceDescription,
  type DescriptionReaders,
  type WorkspaceDescriptionOutcome,
} from './workspace-description';
import {type WorkspaceSyncOutcome, workspaceSyncRecord} from './workspace-name';
import {
  lookupWorkspaceSession,
  type SessionLookup,
  type SessionLookupFn,
  syncDescriptionForCapture,
  syncTabForCapture,
  syncWorkspaceForCapture,
} from './workspace-name-session';

/** The entrypoint a `claude -p` session runs under (measured, see below). */
export const NON_INTERACTIVE_ENTRYPOINT = 'sdk-cli';

/**
 * `metadata.messagesSource` when capture wrote the message fields (K10 c),
 * beside 'report', 'start' and 'backfill'.
 */
export const CAPTURE_MESSAGES_SOURCE = 'capture';

/** The detached child's bounded retry loop (K10 c). */
export const MAX_APPLY_PASSES = 5;

/** The two events this hook records. Anything else is a no-op. */
export type CaptureEvent = 'Stop' | 'UserPromptSubmit';

export type CaptureSkip =
  | 'badSessionId'
  | 'emptyText'
  | 'knobOff'
  | 'noSessionId'
  | 'nonInteractive'
  | 'subagent'
  | 'unreadablePayload'
  | 'unsupportedEvent';

/** The hook payload, as much of it as capture reads. */
export interface CaptureHookInput {
  agent_id?: string | null;
  cwd?: string | null;
  hook_event_name?: string | null;
  last_assistant_message?: string | null;
  prompt?: string | null;
  session_id?: string | null;
  transcript_path?: string | null;
}

export type CaptureDecision =
  | {detail: string; kind: 'skip'; why: CaptureSkip}
  | {
      cwd: string | null;
      event: CaptureEvent;
      kind: 'capture';
      line: MessageLine;
      sessionId: string;
      transcriptPath: string | null;
    };

/**
 * Everything the hook decides BEFORE the knob, as a pure function.
 *
 * ORDER: the event first (anything else is not ours), then the subagent guard
 * (a player's prompts are its conductor's business), then `claude -p`, then the
 * session id, then the text. The knob is read by the caller AFTER this, because
 * it costs two file reads and every earlier skip is free.
 *
 * NON-INTERACTIVE, MEASURED 2026-09-23 (scripts/probe-capture-entrypoint.ts,
 * claude 2.1.280): a `claude -p` session's hooks see CLAUDE_CODE_ENTRYPOINT=
 * `sdk-cli` and its transcript records `entrypoint: "sdk-cli"`; a justin-loop
 * `claude --bg` session's hooks see `cli` and its transcript records `cli` (as
 * do all 25 e2e fixture transcripts on this machine). The payload itself
 * carries no entrypoint. So `sdk-cli` is skipped and `--bg` is kept, per K10.
 */
export function decideCapture(
  input: CaptureHookInput,
  context: {entrypoint: string | null; now: Date},
): CaptureDecision {
  const event = input.hook_event_name;
  if (event !== 'UserPromptSubmit' && event !== 'Stop') {
    return {
      detail: `hook_event_name ${JSON.stringify(event ?? null)} is not UserPromptSubmit or Stop`,
      kind: 'skip',
      why: 'unsupportedEvent',
    };
  }
  if (input.agent_id != null && input.agent_id !== '') {
    return {
      detail: `subagent (agent_id=${input.agent_id}); its conductor owns the thread`,
      kind: 'skip',
      why: 'subagent',
    };
  }
  if (context.entrypoint === NON_INTERACTIVE_ENTRYPOINT) {
    return {
      detail: `CLAUDE_CODE_ENTRYPOINT=${NON_INTERACTIVE_ENTRYPOINT} (a claude -p run)`,
      kind: 'skip',
      why: 'nonInteractive',
    };
  }
  const sessionId = input.session_id ?? null;
  if (sessionId == null || sessionId === '') {
    return {
      detail: 'no session_id in the payload',
      kind: 'skip',
      why: 'noSessionId',
    };
  }
  if (!isSafeSessionId(sessionId)) {
    return {
      detail: `session_id ${JSON.stringify(sessionId)} is not a safe file name`,
      kind: 'skip',
      why: 'badSessionId',
    };
  }
  const role = event === 'UserPromptSubmit' ? 'user' : 'assistant';
  const raw =
    event === 'UserPromptSubmit'
      ? (input.prompt ?? '')
      : (input.last_assistant_message ?? '');
  const text =
    role === 'user' ? capturedUserText(raw) : capturedAssistantText(raw);
  if (text === '') {
    return {
      detail: `the ${role === 'user' ? 'prompt' : 'last assistant message'} is empty after stripping harness noise`,
      kind: 'skip',
      why: 'emptyText',
    };
  }
  const cwd = input.cwd != null && input.cwd !== '' ? input.cwd : null;
  return {
    cwd,
    event,
    kind: 'capture',
    line: {at: context.now.toISOString(), cwd, event, role, text},
    sessionId,
    transcriptPath:
      input.transcript_path != null && input.transcript_path !== ''
        ? input.transcript_path
        : null,
  };
}

// ---------------------------------------------------------------------------
// The hook (K10 a, b, and the spawn of c)
// ---------------------------------------------------------------------------

/** The absolute path of the CLI this module ships in. The child runs THIS code. */
export const CLI_PATH = fileURLToPath(new URL('../cli.ts', import.meta.url));

export interface ApplyRequest {
  /**
   * What computing the prompt-time context line cost, ms (status report v4,
   * home-base-vzwbj.4.1); null when no line was computed (knob off, a Stop).
   * Already INCLUDED in `hookElapsedMs`; recorded apart so its share is
   * visible in capture.jsonl.
   */
  contextLineMs?: number | null;
  cwd: string | null;
  env: EnvLike;
  /**
   * The hook's synchronous wall time up to the spawn, ms. Handed to the child,
   * which records it in capture.jsonl — the only place a REAL hook run's
   * timing survives, since the hook itself prints nothing (K10 b budget).
   */
  hookElapsedMs: number | null;
  sessionId: string;
  transcriptPath: string | null;
}

export type SpawnOutcome =
  | {error: string; kind: 'failed'}
  | {kind: 'spawned'; pid: number | null};

/**
 * Start `thread capture --apply` DETACHED and return at once (K10 c).
 *
 * `detached` puts the child in its own process group, `stdio: 'ignore'` gives
 * it nothing tied to the hook's pipes, and `unref` lets this process exit
 * without waiting. `process.execPath` + this package's own cli.ts means the
 * child runs the SAME build as the hook — not whatever `justin-sdk` a PATH
 * lookup would find from the payload's cwd.
 */
export function spawnDetachedApply(request: ApplyRequest): SpawnOutcome {
  const args = [CLI_PATH, 'thread', 'capture', '--apply', request.sessionId];
  if (request.cwd != null) args.push('--cwd', request.cwd);
  if (request.transcriptPath != null) {
    args.push('--transcript', request.transcriptPath);
  }
  if (request.hookElapsedMs != null) {
    args.push('--hook-ms', String(request.hookElapsedMs));
  }
  if (request.contextLineMs != null) {
    args.push('--line-ms', String(request.contextLineMs));
  }
  try {
    const child = spawn(process.execPath, args, {
      detached: true,
      env: silencedChildEnv(request.env) as NodeJS.ProcessEnv,
      stdio: 'ignore',
    });
    // An async spawn failure (ENOENT) must not become an unhandled 'error' that
    // crashes the hook after it has already done its job. It is still said.
    child.on('error', (error) => {
      console.error(
        `[thread capture] the bead update child failed to start: ${probeErrorMessage(error)}`,
      );
    });
    child.unref();
    return {kind: 'spawned', pid: child.pid ?? null};
  } catch (error) {
    return {error: probeErrorMessage(error), kind: 'failed'};
  }
}

/** One line for `--explain`. */
export function describeCaptureHook(
  decision: CaptureDecision,
  append: AppendOutcome | null,
  spawned: SpawnOutcome | null,
): string {
  if (decision.kind === 'skip')
    return `skip (${decision.why}): ${decision.detail}`;
  const head = `${decision.event} → ${decision.line.role} line for ${decision.sessionId}`;
  if (append == null) return `${head}: not written`;
  if (append.kind === 'failed') return `${head}: NOT LOGGED — ${append.error}`;
  if (append.kind === 'duplicate') {
    return `${head}: duplicate, not appended (${append.reason}); bead update ${spawned?.kind ?? 'not started'}`;
  }
  return `${head}: appended to ${append.path}; bead update ${spawned?.kind === 'spawned' ? `spawned (pid ${spawned.pid ?? '?'})` : `FAILED to start${spawned?.kind === 'failed' ? ` — ${spawned.error}` : ''}`}`;
}

export interface CaptureHookResult {
  append: AppendOutcome | null;
  /**
   * The one line injected into Claude's context (status report v4,
   * home-base-vzwbj.4.1), or null when none was printed: knob off, not a
   * UserPromptSubmit, or nothing to say.
   */
  contextLine: string | null;
  /** What computing it cost, ms; null when it was not computed. */
  contextLineMs: number | null;
  decision: CaptureDecision;
  /** Wall time of the synchronous part, ms (K10 b budget: < 50). */
  elapsedMs: number;
  /** ALWAYS 0. A field so a test can assert it on every path. */
  exitCode: 0;
  spawn: SpawnOutcome | null;
}

/**
 * The prompt-time context line, guarded: a failure here must never cost the
 * capture, so it is said on stderr and the line is dropped (status report v4,
 * home-base-vzwbj.4.1).
 */
function computeContextLine(
  decision: Extract<CaptureDecision, {kind: 'capture'}>,
  env: EnvLike,
  /** `componentConfig.thread.sessionLine`, already resolved (home-base-jj6lf.6). */
  form: ThreadSessionLineForm,
): string | null {
  try {
    return sessionContextLine({
      cwd: decision.cwd,
      env,
      form,
      sessionId: decision.sessionId,
    });
  } catch (error) {
    console.error(
      `[thread capture] the session context line could not be built: ${probeErrorMessage(error)}`,
    );
    return null;
  }
}

/**
 * home-base-ej8ag.5 I6: the Claude Code session name for the first prompt
 * after a compaction, or null. Reads one missing file in a session that never
 * compacted. When session-start recorded more compactions (L) than this has
 * seen (`<sid>.titled.json` `count`), it reads the main transcript once for
 * E, the compactions that count (home-base-ej8ag.5.2 I9: effectiveCompactions,
 * as the reconcile does). When E is above what it has named (`counted`), it
 * reads the bead and names the session sessionName(repoTag, title, marks) with
 * the number the reconcile will write, own + E − K, without waiting for that
 * write. A subagent's compaction raises L, never E: no lookup and no name.
 *
 * Every path that read the transcript records L as seen, so an ordinary
 * prompt reads nothing more than the two small files, with one exception:
 * while a line no main boundary backs is under 60 s old, it is not recorded,
 * because live run 20261203T081026Z showed the transcript still lacking the
 * boundary about 60 ms before the continue prompt's hook ran (whether this
 * hook then saw it was not measured: the live run to settle it was refused by
 * the permission system on 2026-12-03). A session still on its
 * first message as title (auto-title) is not renamed, as the name syncs do
 * not rename it. Not found, an unreadable count, an unknown number or a main
 * transcript that cannot be read: no name, and the compaction is still
 * recorded as seen, so a compaction costs at most one lookup
 * (home-base-ej8ag.5.1 F1). Never throws.
 */
export function compactionSessionTitle(input: {
  /** Tests count the transcript reads; default effectiveCompactions. */
  countCompactions?: typeof effectiveCompactions;
  cwd: string;
  env: EnvLike;
  lookup?: SessionLookupFn;
  /** Tests set the clock; default now. */
  now?: Date;
  sessionId: string;
  /** The hook payload's transcript_path, when it carried one (I9). */
  transcriptPath?: null | string;
}): null | string {
  try {
    const {env, sessionId} = input;
    const starts = readCompactionStarts(compactionStartsPath(env, sessionId));
    if (starts.kind !== 'read' || starts.count === 0) return null;
    const titledPath = `${compactionStartsPath(env, sessionId).replace(/\.starts\.jsonl$/u, '')}.titled.json`;
    // `count`: the starts lines already seen. `counted`: the compactions that
    // count (E) the name already shows; absent in a record from before I9.
    let titled = {count: 0, counted: 0};
    try {
      const parsed = JSON.parse(readFileSync(titledPath, 'utf8')) as {
        count?: unknown;
        counted?: unknown;
      };
      titled = {
        count: typeof parsed.count === 'number' ? parsed.count : 0,
        counted: typeof parsed.counted === 'number' ? parsed.counted : 0,
      };
    } catch {
      titled = {count: 0, counted: 0};
    }
    if (starts.count <= titled.count) return null;
    const markTitled = (counted: number): void => {
      writeFileSync(
        titledPath,
        `${JSON.stringify({count: starts.count, counted})}\n`,
      );
    };
    const effective = (input.countCompactions ?? effectiveCompactions)({
      env,
      sessionId,
      starts,
      transcriptPath: input.transcriptPath ?? null,
    });
    if (effective.kind !== 'read' || effective.count <= titled.counted) {
      // A boundary can reach the file after this prompt's hook has read it
      // (UNBACKED_RETRY_MS). While the newest line is unbacked and recent,
      // record nothing, so the next prompt reads again; after that, a
      // subagent's line is recorded as seen and costs no more reads.
      if (
        effective.kind === 'read' &&
        effective.unbacked > 0 &&
        newestStartIsRecent(starts.lastAt, input.now ?? new Date())
      ) {
        return null;
      }
      markTitled(titled.counted);
      return null;
    }
    const namedNothing = (): null => {
      markTitled(effective.count);
      return null;
    };
    const lookup = (input.lookup ?? lookupWorkspaceSession)({
      cwd: input.cwd,
      env,
      session: sessionId,
    });
    if (lookup.kind !== 'found') return namedNothing();
    const {labels} = lookup.session;
    if (labels.includes(AUTO_TITLE_LABEL)) return namedNothing();
    const counted = countedCompactions(labels);
    if (counted.kind !== 'read') return namedNothing();
    const own = handoffNumberOf(
      {id: lookup.session.beadId, labels},
      realHandoffNumberReaders({
        env,
        fallbackDbs: lookup.db == null ? [] : [lookup.db],
      }),
    );
    if (own.kind === 'unknown') return namedNothing();
    const number = own.number + Math.max(0, effective.count - counted.count);
    const marks = sessionMarksOf(labels, {
      chainNames: lookup.session.chainNames === true,
    });
    const name = sessionName(lookup.session.repoTag, lookup.session.title, {
      ...marks,
      handoff: number === 0 ? null : number,
    });
    markTitled(effective.count);
    return name;
  } catch {
    return null;
  }
}

/**
 * The hook. SYNCHRONOUS, ALWAYS RETURNS exit 0, never throws.
 *
 * STDOUT: nothing — EXCEPT, with `componentConfig.thread.sessionBeads` on, ONE
 * JSON line on a UserPromptSubmit carrying the session context line to Claude
 * (`additionalContext`) and its mirror to Justin (`systemMessage`), through
 * hook-output.ts like every other SDK hook (M3). Claude Code adds a
 * UserPromptSubmit hook's context to the model's context; that is the point
 * of the line (epic home-base-vzwbj.4 D3). With the knob off this hook still
 * never writes stdout.
 */
export function runThreadCaptureHook(
  args: {
    env?: EnvLike;
    explain?: boolean;
    now?: Date;
    spawnApply?: (request: ApplyRequest) => SpawnOutcome;
    stdin?: string;
  } = {},
): CaptureHookResult {
  const started = performance.now();
  const env = args.env ?? process.env;
  const now = args.now ?? new Date();
  const explain = args.explain === true;
  let append: AppendOutcome | null = null;
  let spawned: SpawnOutcome | null = null;
  let contextLine: string | null = null;
  let contextLineMs: number | null = null;
  let sessionTitle: null | string = null;
  // P3 (home-base-vzwbj.4.9): the line is printed AT MOST ONCE. If anything in
  // finish() throws after the emit (the --explain writes, say), the catch below
  // calls finish() again — and a second JSON document on stdout would reach
  // Claude as a second, duplicate context block.
  let emitted = false;

  const finish = (decision: CaptureDecision): CaptureHookResult => {
    if ((contextLine != null || sessionTitle != null) && !emitted) {
      emitted = true;
      emitHookOutput({
        event: 'UserPromptSubmit',
        forClaude: contextLine ?? '',
        sessionTitle,
      });
    }
    const elapsedMs = Math.round((performance.now() - started) * 10) / 10;
    if (explain) {
      console.error(
        `[thread capture] ${describeCaptureHook(decision, append, spawned)}`,
      );
      if (contextLineMs != null) {
        console.error(
          `[thread capture] context line ${contextLine == null ? 'not printed' : 'printed'} (${contextLineMs}ms)`,
        );
      }
      console.error(`[thread capture] ${elapsedMs}ms (synchronous part)`);
    }
    return {
      append,
      contextLine,
      contextLineMs,
      decision,
      elapsedMs,
      exitCode: 0,
      spawn: spawned,
    };
  };

  let input: CaptureHookInput;
  try {
    const raw = args.stdin ?? readFileSync(0, 'utf8');
    const parsed: unknown = raw.trim() === '' ? {} : JSON.parse(raw);
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('the payload is not a JSON object');
    }
    input = parsed as CaptureHookInput;
  } catch (error) {
    return finish({
      detail: `unreadable payload: ${probeErrorMessage(error)}`,
      kind: 'skip',
      why: 'unreadablePayload',
    });
  }

  try {
    const decision = decideCapture(input, {
      entrypoint: env.CLAUDE_CODE_ENTRYPOINT ?? null,
      now,
    });
    if (decision.kind === 'skip') return finish(decision);

    const config = resolveThreadConfig({
      cwd: decision.cwd ?? undefined,
      env,
    });
    if (!config.captureActive) {
      return finish({
        detail: !config.enabled
          ? `componentConfig.thread.enabled is not true (resolved from: ${config.source})`
          : `componentConfig.thread.capture is false (resolved from: ${config.captureSource})`,
        kind: 'skip',
        why: 'knobOff',
      });
    }

    // Before the spawn, so `hookElapsedMs` includes its cost (the ~60 ms
    // budget is measured on that field). Reads files only and never asks br
    // for beads; in a linked worktree it may run `br --version` (~15-20 ms)
    // to tell which DB, and so which export, br uses there (session-line.ts,
    // home-base-dj5m9.1.2). In a bd store it asks bd once, for at most 2.5 s,
    // when the export is not one the SDK stamped (home-base-5igc3.97.8).
    if (decision.event === 'UserPromptSubmit' && config.sessionBeads) {
      const lineStarted = performance.now();
      contextLine = computeContextLine(decision, env, config.sessionLine);
      contextLineMs = Math.round((performance.now() - lineStarted) * 10) / 10;
      // home-base-ej8ag.5 I6: the first prompt after a compaction renames
      // the session (measured: a SessionStart hook's sessionTitle is not
      // honoured, a UserPromptSubmit hook's is, the mod's prompt included).
      if (config.handoff.compact) {
        sessionTitle = compactionSessionTitle({
          cwd: decision.cwd ?? process.cwd(),
          env,
          now,
          sessionId: decision.sessionId,
          transcriptPath: decision.transcriptPath,
        });
      }
    }

    append = appendMessageLine(
      messageLogPath(decision.sessionId, env),
      decision.line,
    );
    if (append.kind === 'failed') {
      console.error(
        `[thread capture] message NOT logged: ${append.path} (${append.error})`,
      );
      return finish(decision);
    }
    // A DUPLICATE still spawns: the log is already right, but the bead may not
    // be — the child applies the log's tail, never this payload, so running it
    // again is harmless and is what heals a bead a failed child left behind.
    const spawnApply = args.spawnApply ?? spawnDetachedApply;
    spawned = spawnApply({
      ...(contextLineMs != null ? {contextLineMs} : {}),
      cwd: decision.cwd,
      env,
      hookElapsedMs: Math.round((performance.now() - started) * 10) / 10,
      sessionId: decision.sessionId,
      transcriptPath: decision.transcriptPath,
    });
    if (spawned.kind === 'failed') {
      console.error(
        `[thread capture] logged, but the bead update could not be started: ${spawned.error}`,
      );
    }
    return finish(decision);
  } catch (error) {
    console.error(
      `[thread capture] unexpected failure, nothing blocked: ${probeErrorMessage(error)}`,
    );
    return finish({
      detail: `internal failure: ${probeErrorMessage(error)}`,
      kind: 'skip',
      why: 'unreadablePayload',
    });
  }
}

// ---------------------------------------------------------------------------
// The detached child (K10 c, d)
// ---------------------------------------------------------------------------

/** What one log says about its session, read from its lines. */
export interface LogSummary {
  count: number;
  firstUser: MessageLine | null;
  lastAssistant: MessageLine | null;
  lastUser: MessageLine | null;
  /** The newest `at` among the lines — the session's last known activity. */
  newestAt: string | null;
}

export function summarizeLog(lines: readonly MessageLine[]): LogSummary {
  const summary: LogSummary = {
    count: lines.length,
    firstUser: null,
    lastAssistant: null,
    lastUser: null,
    newestAt: null,
  };
  for (const line of lines) {
    if (line.role === 'user') {
      summary.firstUser ??= line;
      summary.lastUser = line;
    } else {
      summary.lastAssistant = line;
    }
    if (
      line.at != null &&
      (summary.newestAt == null || line.at > summary.newestAt)
    )
      summary.newestAt = line.at;
  }
  return summary;
}

function metaText(meta: Record<string, unknown>, key: string): string | null {
  const value = meta[key];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function autofillFailureList(meta: Record<string, unknown>): string[] {
  const value = meta.autofillFailures;
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function otherAutofillFailures(meta: Record<string, unknown>): string[] {
  return autofillFailureList(meta).filter(
    (entry) => !entry.startsWith('resumeCommand:'),
  );
}

/**
 * The metadata keys capture owns, from the log's TAIL (K10 c).
 *
 * A key the log cannot speak to is NOT SENT, rather than sent as null: a log
 * that holds only Claude's lines (capture was installed mid-session) says
 * nothing about Justin's last message, and `--metadata` merges, so a null here
 * would erase a value the report or the backfill measured. `firstUserMessage`
 * is filled only where the bead has none — the first message of a session is
 * the transcript's to say, and the log may have started late.
 */
export function capturePatch(
  summary: LogSummary,
  meta: Record<string, unknown>,
  resume: ResumeFill | null = null,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    messageCount: summary.count,
    messagesSource: CAPTURE_MESSAGES_SOURCE,
  };
  // k0b8n.15: ONLY when the bead has no resume command. One a report or the
  // backfill wrote is theirs, and is never overwritten from here.
  if (resume != null && metaText(meta, 'resumeCommand') == null) {
    const others = otherAutofillFailures(meta);
    if (resume.command != null) {
      patch.resumeCommand = resume.command;
      // A reason recorded by an earlier failed attempt is now false. Dropped
      // only when there was one, so an untouched list is not rewritten.
      if (others.length !== autofillFailureList(meta).length) {
        patch.autofillFailures = others;
      }
    } else {
      // Still unbuildable: the reason goes where `thread show` looks for it,
      // keyed `resumeCommand:`, so it never prints "no reason recorded".
      patch.autofillFailures = [...others, resume.failure];
    }
  }
  if (summary.lastUser != null) {
    patch.lastUserMessage = summary.lastUser.text;
    patch.lastUserMessageAt = summary.lastUser.at;
  }
  if (summary.lastAssistant != null) {
    patch.lastAssistantMessage = summary.lastAssistant.text;
    patch.lastAssistantMessageAt = summary.lastAssistant.at;
  }
  if (summary.newestAt != null) patch.lastActivityAt = summary.newestAt;
  if (metaText(meta, 'firstUserMessage') == null && summary.firstUser != null) {
    patch.firstUserMessage = summary.firstUser.text;
    patch.firstUserMessageAt = summary.firstUser.at;
  }
  return patch;
}

/**
 * Would merging `patch` change anything? By VALUE: `autofillFailures` is an
 * array, and comparing arrays by identity would call every pass a change and
 * turn an unchanged log into a bd write per turn.
 */
function patchChanges(
  patch: Record<string, unknown>,
  meta: Record<string, unknown>,
): boolean {
  return Object.entries(patch).some(
    ([key, value]) =>
      JSON.stringify(meta[key] ?? null) !== JSON.stringify(value ?? null),
  );
}

// ---- the transcript, read at most once per child (k0b8n.15, k0b8n.16) -------

/**
 * The transcript as one child run read it. `unavailable` is a MEASURED failure
 * to read it, carrying why — never an empty transcript (rule 7).
 */
export type TranscriptRead =
  | {error: string; kind: 'unavailable'}
  | {extracted: TranscriptTurns; kind: 'read'; path: string};

/**
 * Read this session's transcript: the payload's path when the hook passed one,
 * else the by-session-id search `thread start` uses. ONE forward pass
 * (`extractTranscriptTurns`), shared by the seed and the resume fill.
 */
export function readTranscriptForCapture(
  options: Pick<ApplyOptions, 'env' | 'sessionId' | 'transcriptPath'>,
): TranscriptRead {
  const env = options.env ?? process.env;
  let path = options.transcriptPath ?? null;
  if (path == null || path === '') {
    const lookup = findTranscript(options.sessionId, env);
    if (lookup.status !== 'found') {
      return {
        error:
          lookup.status === 'failed'
            ? lookup.error
            : `no transcript for ${options.sessionId} under ${lookup.searched}`,
        kind: 'unavailable',
      };
    }
    path = lookup.path;
  }
  try {
    return {extracted: extractTranscriptTurns(path), kind: 'read', path};
  } catch (error) {
    return {
      error: `read ${path}: ${probeErrorMessage(error)}`,
      kind: 'unavailable',
    };
  }
}

/** `readTranscriptForCapture`, run at most once however often it is asked. */
export function memoizedTranscript(
  options: Pick<ApplyOptions, 'env' | 'sessionId' | 'transcriptPath'>,
): () => TranscriptRead {
  let read: TranscriptRead | null = null;
  return () => (read ??= readTranscriptForCapture(options));
}

/** A resume command, or the `resumeCommand:`-keyed reason there is none. */
export type ResumeFill =
  | {command: null; failure: string}
  | {command: string; failure: string | null};

/**
 * The resume command the BACKFILL would compute (k0b8n.15): the same
 * `buildResumeCommand`, fed the same first/last record cwd and the session id
 * the transcript records, exactly as `extractTranscriptMessages` feeds it.
 */
export function resumeFillFrom(transcript: TranscriptRead): ResumeFill {
  if (transcript.kind === 'unavailable') {
    return {command: null, failure: `resumeCommand: ${transcript.error}`};
  }
  const built = buildResumeCommand({
    firstCwd: transcript.extracted.firstCwd,
    lastCwd: transcript.extracted.lastCwd,
    sessionId: transcript.extracted.sessionId,
    transcriptPath: transcript.path,
  });
  if (built.command != null) {
    return {command: built.command, failure: built.failure};
  }
  return {
    command: null,
    failure: built.failure ?? 'resumeCommand: no reason given by the builder',
  };
}

// ---- the seed (k0b8n.16) -----------------------------------------------------

/**
 * What seeding this session's log did. Only `seeded` writes the stamp, so a
 * session whose transcript could not be read is tried again next capture.
 */
export type SeedOutcome =
  | {kind: 'alreadySeeded'}
  | {error: string; kind: 'failed'}
  | {
      carried: number;
      kind: 'seeded';
      messages: number;
      /** False when the log already said exactly this (the backfill got here first). */
      rewrote: boolean;
      /** Set when the stamp could not be written: the next capture seeds again. */
      stampError: string | null;
    };

export function isLogSeeded(sessionId: string, env: EnvLike): boolean {
  try {
    return statSync(captureSeedStampPath(sessionId, env)).isFile();
  } catch {
    return false;
  }
}

/**
 * Rebuild the log from the transcript ONCE per session (home-base-k0b8n.16).
 *
 * WHY: a session already running when the capture hooks landed has a log that
 * starts mid-session — the conductor's held four Stop lines and no user line,
 * so its bead's "Last user message" stayed on a four-day-old brief. The fix is
 * the backfill's own authoritative rewrite (`syncMessageLogFromTurns`, with its
 * carry rule for live lines the transcript does not have), run by the capture
 * child the first time it sees the session, then never again: the sidecar
 * stamp marks it. Called with the per-session lock held, before the first
 * pass, so the pass applies the seeded log's tail.
 *
 * SYNCHRONOUS on purpose: the lock is taken and the first pass reads the log
 * before the child's first await, which is what the convergence argument in
 * `applyCapture` leans on (and what its test pins).
 */
export function seedMessageLogOnce(
  options: Pick<ApplyOptions, 'env' | 'sessionId'>,
  transcript: () => TranscriptRead,
): SeedOutcome {
  const env = options.env ?? process.env;
  if (isLogSeeded(options.sessionId, env)) return {kind: 'alreadySeeded'};
  const read = transcript();
  if (read.kind === 'unavailable') return {error: read.error, kind: 'failed'};
  const synced = syncMessageLogFromTurns({
    env,
    extracted: read.extracted,
    sessionId: options.sessionId,
  });
  if (synced.kind === 'failed') return {error: synced.error, kind: 'failed'};
  let stampError: string | null = null;
  try {
    mkdirSync(captureLocksDir(env), {recursive: true});
    writeFileSync(
      captureSeedStampPath(options.sessionId, env),
      `${JSON.stringify({at: new Date().toISOString(), from: read.path})}\n`,
    );
  } catch (error) {
    stampError = probeErrorMessage(error);
  }
  return {
    carried: synced.carried,
    kind: 'seeded',
    messages: synced.messages,
    rewrote: synced.kind === 'written',
    stampError,
  };
}

/**
 * What one pass did to the bead. `private` (home-base-bj5xm D1, D3): the
 * session must not reach the threads repo, so no bd call was made; its message
 * stays in the local log.
 */
export type ApplyPassOutcome =
  | {kind: 'noLog'}
  | {kind: 'private'; reason: string}
  | {error: string; kind: 'logUnreadable'}
  | {failure: BdFailure; kind: 'bdFailed'; stage: string}
  | {
      adopted: boolean;
      created: boolean;
      kind: 'applied';
      /** Set when a status write failed; the metadata write still happened. */
      statusFailure: BdFailure | null;
      threadId: string;
      wrote: boolean;
    };

export interface ApplyOptions {
  /** Overrides componentConfig.thread.autoCommit. Tests pin it. */
  autoCommit?: boolean;
  /**
   * componentConfig.thread.handoff.autoPickup (home-base-npbse.1.2).
   * `runThreadCaptureApply` resolves it when absent; absent here means off.
   */
  autoPickup?: boolean;
  /** What the chain-name self-heal uses; tests inject a failing registry. */
  chainNamer?: ChainNamer;
  /**
   * componentConfig.thread.chainNames (home-base-l2ejg.11).
   * `runThreadCaptureApply` resolves it when absent; absent here means off.
   */
  chainNames?: boolean;
  /** The cmux runner for workspace naming; tests inject a fake. */
  cmux?: CmuxRunner;
  /**
   * componentConfig.thread.handoff.compact (home-base-ej8ag.5 I1): count each
   * compaction into the session's number. `runThreadCaptureApply` resolves it
   * when absent; absent here means off.
   */
  compactIteration?: boolean;
  /** The compaction reconcile's br write (tests inject a failing one). */
  compactIterationWrite?: (change: {add: string[]; remove: string[]}) => {
    detail: string;
    ok: boolean;
  };
  /** The spawning hook's context-line ms (`--line-ms`), recorded as-is. */
  contextLineMs?: number | null;
  cwd?: string | null;
  /**
   * F2: true when `cwd` is the CLI's own directory because `--apply` was run
   * without `--cwd`; the run record then names the default.
   */
  cwdDefaulted?: boolean;
  /** What the workspace description reads; tests inject fixtures. */
  descriptionReaders?: DescriptionReaders;
  env?: EnvLike;
  /** What the self-heal reads (home-base-6n7my.2 D5); tests inject these. */
  handoffNumberReaders?: ChainReaders;
  /** The spawning hook's synchronous ms (`--hook-ms`), recorded as-is. */
  hookElapsedMs?: number | null;
  /**
   * The session lookup for workspace naming and tab titles (default
   * lookupWorkspaceSession); tests inject a counting one (home-base-mbnjv.8
   * F3: one lookup per capture run).
   */
  lookupSession?: SessionLookupFn;
  /**
   * Whether to name the session's cmux workspace after the bead is ensured
   * (home-base-j8q3e.5 D4 a). `runThreadCaptureApply` resolves it from
   * componentConfig.thread.nameWorkspaces when absent; absent here means off.
   */
  nameWorkspaces?: boolean;
  now?: Date;
  /** The pickup attempt; tests inject a throwing one. */
  runPickup?: (input: AutoPickupInput) => Promise<CapturePickupOutcome | null>;
  /**
   * Whether to file the session bead in the repo (status report v4,
   * home-base-vzwbj.4.1). `runThreadCaptureApply` resolves it from
   * componentConfig.thread.sessionBeads when absent; absent here means off.
   */
  sessionBeads?: boolean;
  sessionId: string;
  transcriptPath?: string | null;
}

/**
 * ONE pass: read the whole log, find or create the thread, merge the tail.
 *
 * FIND OR CREATE, never duplicate: `findThreadBySession` returns a MEASURED
 * absence or a failure, and only the former creates — through `thread
 * start`'s own create path, so the bead is exactly the one `thread start`
 * would have made (placeholder title, "NO REPORT YET" body, start metadata).
 *
 * OWNERSHIP (K5, K10 c): the title, description, notes and status of an
 * existing bead are never touched — the report path owns them — with ONE
 * exception: a bead `thread backfill` made (`source: 'backfill'`, status
 * `open`) is moved to `in_progress`, because its session is demonstrably live.
 * Its BODY stays as the backfill wrote it. A CLOSED thread keeps its status:
 * capture refreshes its messages and nothing else.
 */
export async function applyCaptureOnce(
  options: ApplyOptions,
  ctx: BdContext = bdContext(options.env ?? process.env),
  transcript: () => TranscriptRead = memoizedTranscript(options),
): Promise<ApplyPassOutcome> {
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  // home-base-bj5xm: FIRST, before the log or bd. A private session gets no
  // thread bead and no update; the adapter refuses its writes too, and this
  // check makes the skip a named outcome rather than a bd failure. A missing
  // cwd is D3's "cannot tell", and so private.
  const owner = ownerOf(options.sessionId, [options.cwd]);
  const privacy = sessionPrivacy(owner, env);
  if (privacy.kind === 'private') {
    return {kind: 'private', reason: privacy.reason};
  }
  const log = readMessageLog(options.sessionId, env);
  if (log.kind === 'missing') return {kind: 'noLog'};
  if (log.kind === 'failed') return {error: log.error, kind: 'logUnreadable'};
  const summary = summarizeLog(log.lines);

  const found = await findThreadBySession(ctx, options.sessionId);
  if (!found.ok)
    return {failure: found.failure, kind: 'bdFailed', stage: 'lookup'};

  let thread: BdIssue | null = found.value;
  let meta: Record<string, unknown> = thread?.metadata ?? {};
  let created = false;
  let adopted = false;
  let statusFailure: BdFailure | null = null;

  if (thread == null) {
    const {collectThreadFacts} = await import('./facts');
    const {createStartThread, startThreadFields} = await import('./start');
    const facts = collectThreadFacts({
      cwd: options.cwd ?? undefined,
      env,
      now,
      sessionId: options.sessionId,
      transcriptPath: options.transcriptPath ?? null,
    });
    const fields = startThreadFields({
      facts,
      sessionId: options.sessionId,
      startedAt: now.toISOString(),
    });
    const made = await createStartThread(ctx, owner, fields);
    if (!made.ok)
      return {failure: made.failure, kind: 'bdFailed', stage: 'create'};
    created = true;
    statusFailure = made.statusFailure;
    thread = {
      id: made.threadId,
      metadata: fields.metadata,
      status: 'in_progress',
    };
    meta = fields.metadata;
  } else if (thread.status === 'open' && meta.source === 'backfill') {
    const moved = await setThreadInProgress(ctx, owner, thread.id);
    if (moved.ok) adopted = true;
    else statusFailure = moved.failure;
  }

  // k0b8n.15: a start- or capture-created bead has no resume command (start
  // ran before the transcript existed). The transcript is read only then.
  const resume =
    metaText(meta, 'resumeCommand') == null
      ? resumeFillFrom(transcript())
      : null;
  const patch = capturePatch(summary, meta, resume);
  if (!patchChanges(patch, meta)) {
    return {
      adopted,
      created,
      kind: 'applied',
      statusFailure,
      threadId: thread.id,
      wrote: created || adopted,
    };
  }
  const merged = await mergeMetadata(ctx, owner, thread.id, patch);
  if (!merged.ok)
    return {failure: merged.failure, kind: 'bdFailed', stage: 'metadata'};
  return {
    adopted,
    created,
    kind: 'applied',
    statusFailure,
    threadId: thread.id,
    wrote: true,
  };
}

// ---- the per-session lock ---------------------------------------------------

/**
 * Take the session's lock, or return false AT ONCE — never wait (K10 c).
 *
 * The O_EXCL + pid pattern of `acquireCommitLock`: a holder that died leaves its
 * pid behind, and a MEASURABLY dead owner's lock is stolen. "Could not tell"
 * leaves it alone; the dirty stamp still records that there is work.
 */
export function tryCaptureLock(sessionId: string, env: EnvLike): boolean {
  const path = captureLockPath(sessionId, env);
  try {
    mkdirSync(captureLocksDir(env), {recursive: true});
  } catch {
    return false;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(path, 'wx');
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch {
      // home-base-ttztr: the one holder rule, shared with `thread request
      // --continues` and `thread status` (capture-lock.ts).
      if (readCaptureLockHolder(sessionId, env).kind !== 'gone') return false;
      try {
        rmSync(path, {force: true});
      } catch {
        return false;
      }
    }
  }
  return false;
}

export function releaseCaptureLock(sessionId: string, env: EnvLike): void {
  try {
    rmSync(captureLockPath(sessionId, env), {force: true});
  } catch {
    // A stranded lock is stolen by the next child's dead-pid test.
  }
}

function dirtyExists(sessionId: string, env: EnvLike): boolean {
  try {
    return statSync(captureDirtyPath(sessionId, env)).isFile();
  } catch {
    return false;
  }
}

function clearDirty(sessionId: string, env: EnvLike): void {
  try {
    rmSync(captureDirtyPath(sessionId, env), {force: true});
  } catch {
    // Left in place, it only costs one extra (idempotent) pass.
  }
}

function markDirty(sessionId: string, env: EnvLike): void {
  try {
    mkdirSync(captureLocksDir(env), {recursive: true});
    writeFileSync(captureDirtyPath(sessionId, env), `${Date.now()}\n`);
  } catch {
    // Cannot even mark: the holder may miss this message until the next turn,
    // whose child applies the log's tail, which includes it.
  }
}

export type CaptureApplyOutcome =
  | {kind: 'deferred'}
  | {
      /**
       * What the chain-name self-heal did (home-base-l2ejg.11); absent when
       * the knob is off or the workspace sync did not run.
       */
      chainName?: ChainNameHeal | null;
      /**
       * What refreshing the bead's cmux labels did (home-base-ys9t7.9.1 B4);
       * absent or null when the workspace sync did not run.
       */
      cmuxLabels?: CmuxLabelsOutcome | null;
      commit: CommitOutcome | null;
      /**
       * What counting compactions into the number did (home-base-ej8ag.5 I4);
       * absent when it did not run.
       */
      compactionIteration?: CompactionIterationReconcile;
      /**
       * What the handoff number's self-heal did (home-base-6n7my.2 D5); absent
       * when the workspace sync did not run.
       */
      handoffNumber?: HandoffNumberHeal | null;
      kind: 'ran';
      last: ApplyPassOutcome;
      passes: number;
      /**
       * What filing the repo's session bead did (status report v4,
       * home-base-vzwbj.4.1); null when componentConfig.thread.sessionBeads
       * is off, so a knob-off run records nothing new.
       */
      /** home-base-npbse.1.2: absent on a session that carries no successor mark. */
      pickup?: CapturePickupOutcome;
      /** What the one-time seed did before the first pass (k0b8n.16). */
      seed: SeedOutcome;
      sessionBead: SessionBeadOutcome | null;
      /**
       * What writing the status line's file did (home-base-yukaf.6); null when
       * componentConfig.thread.sessionBeads is off.
       */
      statusFile: StatusFileOutcome | null;
      /**
       * What titling the session's own tab did (home-base-mbnjv.3 item 5);
       * absent or null when the workspace sync did not run.
       */
      tabTitle?: TabTitleOutcome | null;
      /**
       * What writing the workspace description did (home-base-jm5kg.18);
       * absent or null when the knob is off or the workspace sync did not run.
       */
      workspaceDescription?: null | WorkspaceDescriptionOutcome;
      /**
       * What naming the cmux workspace did (home-base-j8q3e.5 D4 a); null
       * when no session bead was ensured or nameWorkspaces is off.
       */
      workspaceName: WorkspaceSyncOutcome | null;
    };

/**
 * home-base-ys9t7.9.1 B4: what refreshing the session bead's cmux labels did.
 * `updated` carries the labels as they are now.
 */
export type CmuxLabelsOutcome =
  | {detail: string; kind: 'failed'}
  | {kind: 'current'}
  | {detail: string; kind: 'updated'; labels: string[]};

/** The B4 refresh, from the capture run's one session lookup. Never throws. */
export function refreshCmuxLabels(
  lookup: SessionLookup,
  env: EnvLike,
): CmuxLabelsOutcome {
  if (lookup.kind === 'failed') {
    return {detail: `no session bead read: ${lookup.reason}`, kind: 'failed'};
  }
  const edit = cmuxLabelRefresh(lookup.session.labels, env);
  if (edit == null) return {kind: 'current'};
  if (lookup.db == null) {
    return {
      detail: 'the beads DB of the session bead is not known',
      kind: 'failed',
    };
  }
  try {
    const written = brUpdate({db: lookup.db, env}, lookup.session.beadId, edit);
    if (written.kind === 'failed') {
      return {
        detail: `br update failed: ${describeBrFailed(written)}`,
        kind: 'failed',
      };
    }
  } catch (error) {
    return {detail: `threw: ${probeErrorMessage(error)}`, kind: 'failed'};
  }
  const labels = [
    ...lookup.session.labels.filter(
      (label) => !edit.removeLabels.includes(label),
    ),
    ...edit.addLabels,
  ];
  return {
    detail: `cmux labels now ${edit.addLabels.join(', ')} (were ${edit.removeLabels.length > 0 ? edit.removeLabels.join(', ') : 'none'})`,
    kind: 'updated',
    labels,
  };
}

/**
 * File the session bead from the log's first user line. A thrown ensure is a
 * failed one, never a lost capture.
 */
function ensureSessionBeadFromLog(
  options: ApplyOptions,
  env: EnvLike,
): SessionBeadOutcome {
  try {
    const log = readMessageLog(options.sessionId, env);
    const firstUser =
      log.kind === 'read' ? summarizeLog(log.lines).firstUser : null;
    return ensureSessionBead({
      // home-base-9fp8c.6: a spawned session's bead is filed with the chain
      // name reserved for it, under the knobs that let healChainName claim it.
      birth:
        options.nameWorkspaces === true && options.chainNames === true
          ? () =>
              chainNameBirth({
                env,
                sessionId: options.sessionId,
                ...(options.now != null ? {now: options.now} : {}),
              })
          : null,
      cwd: options.cwd ?? null,
      env,
      firstPrompt:
        firstUser != null ? {at: firstUser.at, text: firstUser.text} : null,
      now: options.now ?? new Date(),
      sessionId: options.sessionId,
    });
  } catch (error) {
    return {
      detail: `threw: ${probeErrorMessage(error)}`,
      kind: 'failed',
    };
  }
}

/**
 * home-base-npbse.1.2: one pickup attempt for a marked session. A throw is a
 * failed attempt in the run record, never a lost capture. Even the failure's own
 * record is guarded, because a full disk must not stop the capture either.
 */
async function pickupForCapture(
  options: ApplyOptions,
  env: EnvLike,
): Promise<CapturePickupOutcome | null> {
  try {
    const run =
      options.runPickup ??
      (await import('./handoff-auto-pickup-run')).runAutoPickup;
    return await run({
      cwd: options.cwd ?? process.cwd(),
      env,
      now: options.now ?? new Date(),
      sessionId: options.sessionId,
    });
  } catch (error) {
    return {
      kind: 'failed',
      reason: `threw: ${probeErrorMessage(error)}`,
      step: 'threw',
    };
  }
}

/**
 * home-base-ej8ag.5 I4 where nameWorkspaces is off: the lookup the name syncs
 * would have made, made only when session-start counted a compaction, so a
 * session that never compacted pays one missing-file read. Never throws.
 */
function reconcileWithoutNames(
  options: ApplyOptions,
  env: EnvLike,
): CompactionIterationReconcile {
  try {
    const starts = readCompactionStarts(
      compactionStartsPath(env, options.sessionId),
    );
    if (starts.kind === 'read' && starts.count === 0) {
      return {count: 0, kind: 'current'};
    }
    const lookup = (options.lookupSession ?? lookupWorkspaceSession)({
      cwd: options.cwd ?? process.cwd(),
      env,
      session: options.sessionId,
    });
    if (lookup.kind !== 'found') {
      return {
        detail: `the session bead could not be read: ${lookup.reason}`,
        kind: 'failed',
      };
    }
    return reconcileCompactionIteration({
      beadId: lookup.session.beadId,
      db: lookup.db ?? null,
      enabled: true,
      env,
      labels: lookup.session.labels,
      sessionId: options.sessionId,
      transcriptPath: options.transcriptPath ?? null,
      ...(options.handoffNumberReaders != null
        ? {readers: options.handoffNumberReaders}
        : {}),
      ...(options.compactIterationWrite != null
        ? {write: options.compactIterationWrite}
        : {}),
    });
  } catch (error) {
    return {detail: `threw: ${probeErrorMessage(error)}`, kind: 'failed'};
  }
}

/**
 * The child's whole job: take the lock, apply until no newer message is
 * waiting, release, commit once (K10 c, d).
 *
 * THE CONVERGENCE ARGUMENT. Every pass applies the log's TAIL, never the
 * payload that spawned it, so a late pass is always at least as new as an early
 * one. A child that finds the lock held marks the session dirty and tries the
 * lock ONCE more — closing the window where the holder released between the
 * first try and the mark — then leaves. The holder clears the mark before each
 * pass and loops while one reappears; after releasing it checks once more and
 * re-takes the lock if a mark landed in between. So the newest message is
 * always applied by SOMEONE, and at most one bd writer per session exists.
 */
export async function applyCapture(
  options: ApplyOptions,
): Promise<CaptureApplyOutcome> {
  const env = options.env ?? process.env;
  const {sessionId} = options;
  if (!tryCaptureLock(sessionId, env)) {
    markDirty(sessionId, env);
    if (!tryCaptureLock(sessionId, env)) return {kind: 'deferred'};
  }
  // ONE context for every pass, so an export-only failure any pass hit
  // (`exportUnstaged`) reaches the commit below instead of being forgotten.
  const ctx = bdContext(env);
  // ONE transcript read per child, shared by the seed and the resume fill.
  const transcript = memoizedTranscript(options);
  let holding = true;
  let passes = 0;
  let last: ApplyPassOutcome = {kind: 'noLog'};
  let wrote = false;
  let threadId: string | null = null;
  let seed: SeedOutcome = {kind: 'alreadySeeded'};
  let sessionBead: SessionBeadOutcome | null = null;
  let pickup: CapturePickupOutcome | null = null;
  let workspaceName: WorkspaceSyncOutcome | null = null;
  let tabTitle: TabTitleOutcome | null = null;
  let workspaceDescription: null | WorkspaceDescriptionOutcome = null;
  let cmuxLabels: CmuxLabelsOutcome | null = null;
  let handoffNumber: HandoffNumberHeal | null = null;
  let compactionIteration: CompactionIterationReconcile | null = null;
  let chainName: ChainNameHeal | null = null;
  try {
    // Under the lock, before the first pass: the pass then applies the seeded
    // log's tail. A thrown seed is a failed one, never a lost capture.
    try {
      seed = seedMessageLogOnce(options, transcript);
    } catch (error) {
      seed = {error: probeErrorMessage(error), kind: 'failed'};
    }
    // Status report v4 (home-base-vzwbj.4.1): the repo's session bead, IN
    // ADDITION to the ~/Dev/threads thread bead below, which is untouched.
    // Under the lock, so two children of one session never file two beads;
    // after the seed, so the log's first user line is the session's first
    // prompt even when capture started mid-session.
    if (options.sessionBeads === true) {
      sessionBead = ensureSessionBeadFromLog(options, env);
      // home-base-npbse.1.2: before the names sync, so a successor that just
      // took its predecessor's title names its workspace after it. The wrapper
      // never throws: this code reaches every open session on its next prompt.
      if (
        options.autoPickup === true &&
        (sessionBead.kind === 'created' || sessionBead.kind === 'exists')
      ) {
        pickup = await pickupForCapture(options, env);
      }
      // D4 a: under the per-session lock, so two children of one session
      // never race on the record. Every cmux call has a timeout.
      if (
        options.nameWorkspaces === true &&
        (sessionBead.kind === 'created' || sessionBead.kind === 'exists')
      ) {
        const cwd = options.cwd ?? process.cwd();
        // home-base-mbnjv.8 F3: ONE session lookup (a br read and a git
        // rev-parse) for both syncs below; the tab sync used to repeat it.
        let lookup: SessionLookup;
        try {
          lookup = (options.lookupSession ?? lookupWorkspaceSession)({
            cwd,
            env,
            session: options.sessionId,
          });
        } catch (error) {
          lookup = {
            kind: 'failed',
            reason: `the session lookup threw: ${probeErrorMessage(error)}`,
          };
        }
        // home-base-ys9t7.9.1 B4: point the bead's cmux labels at the pane
        // this prompt came from, before the syncs read them.
        cmuxLabels = refreshCmuxLabels(lookup, env);
        if (cmuxLabels.kind === 'updated' && lookup.kind === 'found') {
          lookup = {
            ...lookup,
            session: {...lookup.session, labels: cmuxLabels.labels},
          };
        }
        // home-base-6n7my.2 D5: before the syncs, so a session linked before the
        // label existed shows its number on this very prompt. It never throws.
        if (lookup.kind === 'found') {
          handoffNumber = healHandoffNumber({
            beadId: lookup.session.beadId,
            db: lookup.db ?? null,
            env,
            labels: lookup.session.labels,
            ...(options.handoffNumberReaders != null
              ? {readers: options.handoffNumberReaders}
              : {}),
          });
          if (handoffNumber.kind === 'stamped') {
            lookup = {
              ...lookup,
              session: {...lookup.session, labels: handoffNumber.labels},
            };
          }
          // home-base-ej8ag.5 I4: after the heal, before the syncs, so the
          // tab and workspace show the counted compaction on this very run.
          // It never throws; a failure is retried by the next run.
          if (options.compactIteration === true) {
            compactionIteration = reconcileCompactionIteration({
              beadId: lookup.session.beadId,
              db: lookup.db ?? null,
              enabled: true,
              env,
              labels: lookup.session.labels,
              sessionId: options.sessionId,
              transcriptPath: options.transcriptPath ?? null,
              ...(options.handoffNumberReaders != null
                ? {readers: options.handoffNumberReaders}
                : {}),
              ...(options.compactIterationWrite != null
                ? {write: options.compactIterationWrite}
                : {}),
            });
            if (compactionIteration.kind === 'bumped') {
              lookup = {
                ...lookup,
                session: {
                  ...lookup.session,
                  labels: compactionIteration.labels,
                },
              };
            }
          }
          // home-base-l2ejg.11: after the number, before the syncs, so the
          // names show the chain's name on this very prompt. It never throws,
          // and a failure leaves the session unnamed, in the run record.
          chainName = healChainName({
            beadId: lookup.session.beadId,
            db: lookup.db ?? null,
            enabled: options.chainNames === true,
            env,
            labels: lookup.session.labels,
            sessionId: options.sessionId,
            ...(options.chainNamer != null ? {namer: options.chainNamer} : {}),
            ...(options.handoffNumberReaders != null
              ? {readers: options.handoffNumberReaders}
              : {}),
          });
          if (chainName.kind === 'named') {
            lookup = {
              ...lookup,
              session: {...lookup.session, labels: chainName.labels},
            };
          }
        }
        try {
          workspaceName = await syncWorkspaceForCapture({
            cwd,
            enabled: true,
            env,
            lookup,
            run: options.cmux,
          });
        } catch (error) {
          workspaceName = {
            kind: 'failed',
            reason: `threw: ${probeErrorMessage(error)}`,
            workspaceId: null,
          };
        }
        // home-base-mbnjv.3 item 5: after the workspace, so a successor that
        // just took the workspace name also titles its tab.
        try {
          tabTitle = await syncTabForCapture({
            cwd,
            env,
            lookup,
            run: options.cmux,
          });
        } catch (error) {
          tabTitle = {
            kind: 'failed',
            reason: `threw: ${probeErrorMessage(error)}`,
          };
        }
        // home-base-jm5kg.18: after the name sync, which resolved the
        // workspace. A failure lands in the run record and leaves the text.
        try {
          workspaceDescription = await syncDescriptionForCapture({
            cwd,
            env,
            lookup,
            nameOutcome: workspaceName,
            readers: options.descriptionReaders,
            run: options.cmux,
          });
        } catch (error) {
          workspaceDescription = {
            kind: 'failed',
            reason: `threw: ${probeErrorMessage(error)}`,
            workspaceId: null,
          };
        }
      } else if (
        options.compactIteration === true &&
        (sessionBead.kind === 'created' || sessionBead.kind === 'exists')
      ) {
        // home-base-ej8ag.5 I1: the number counts compactions whatever the
        // naming knob says; with no names to sync it needs its own lookup,
        // made only when session-start counted a compaction.
        compactionIteration = reconcileWithoutNames(options, env);
      }
    }
    for (;;) {
      do {
        clearDirty(sessionId, env);
        last = await applyCaptureOnce(options, ctx, transcript);
        passes += 1;
        if (last.kind === 'applied') {
          wrote ||= last.wrote;
          threadId = last.threadId;
        }
      } while (
        last.kind === 'applied' &&
        dirtyExists(sessionId, env) &&
        passes < MAX_APPLY_PASSES
      );
      releaseCaptureLock(sessionId, env);
      holding = false;
      if (
        last.kind !== 'applied' ||
        passes >= MAX_APPLY_PASSES ||
        !dirtyExists(sessionId, env)
      ) {
        break;
      }
      if (!tryCaptureLock(sessionId, env)) break;
      holding = true;
    }
  } finally {
    if (holding) releaseCaptureLock(sessionId, env);
  }

  // ONE commit per child, PUSH FORCED OFF (K10 d): a push per turn per session
  // is network noise, and the next report / backfill / answer pushes the whole
  // branch anyway.
  let commit: CommitOutcome | null = null;
  if (wrote && threadId != null) {
    commit = commitThreadsRepo(`thread ${threadId}: capture`, {
      autoCommit: options.autoCommit,
      autoPush: false,
      dir: ctx.repoDir,
      env,
      exportUnstaged: ctx.exportUnstaged,
    });
  }
  // D-STATUSLINE (home-base-yukaf.6): the status line's file, after the
  // session bead exists. Never throws; a failure lands in the run record,
  // because this child's stderr is ignored.
  const statusFile =
    options.sessionBeads === true
      ? await writeStatusForSession({
          cwd: options.cwd ?? process.cwd(),
          env,
          // F13: never overwrite a done/archive mark written while this ran.
          keepNewer: true,
          now: options.now ?? new Date(),
          sessionId,
        })
      : null;
  return {
    commit,
    kind: 'ran',
    last,
    passes,
    seed,
    sessionBead,
    statusFile,
    tabTitle,
    workspaceName,
    ...(workspaceDescription == null ? {} : {workspaceDescription}),
    ...(cmuxLabels == null ? {} : {cmuxLabels}),
    ...(handoffNumber == null ? {} : {handoffNumber}),
    ...(compactionIteration == null ? {} : {compactionIteration}),
    ...(chainName == null || chainName.kind === 'off' ? {} : {chainName}),
    ...(pickup == null ? {} : {pickup}),
  };
}

/** The one JSON line a child run appends to `<stateDir>/capture.jsonl`. */
export function captureRunRecord(
  sessionId: string,
  outcome: CaptureApplyOutcome | {error: string; kind: 'threw'},
  elapsedMs: number,
  now: Date,
  hookElapsedMs: number | null = null,
  contextLineMs: number | null = null,
  cwdDefaulted: string | null = null,
): Record<string, unknown> {
  // hookElapsedMs is null when the child was started by hand (no --hook-ms):
  // "not measured", never 0. contextLineMs is written only when the hook
  // measured one (status report v4), so a knob-off record is unchanged.
  // cwdDefaulted (F2) only when `--apply` ran without --cwd.
  const base = {
    at: now.toISOString(),
    ...(contextLineMs != null ? {contextLineMs} : {}),
    ...(cwdDefaulted != null
      ? {cwdDefaulted: `cwd defaulted to ${cwdDefaulted}`}
      : {}),
    elapsedMs,
    hookElapsedMs,
    sessionId,
  };
  if (outcome.kind === 'threw') {
    return {...base, error: outcome.error, outcome: 'threw'};
  }
  if (outcome.kind === 'deferred') {
    return {...base, outcome: 'deferred'};
  }
  const {last} = outcome;
  const record: Record<string, unknown> = {
    ...base,
    commit: outcome.commit?.kind ?? null,
    outcome: last.kind,
    passes: outcome.passes,
    // k0b8n.16: the seed is once per session, so this is where "was it
    // seeded, and from what" is answered after the fact.
    seed: outcome.seed,
  };
  // Status report v4: present only when the knob is on.
  if (outcome.sessionBead != null) {
    record.sessionBead =
      cwdDefaulted != null
        ? {
            ...outcome.sessionBead,
            detail: `${outcome.sessionBead.detail} (cwd defaulted to ${cwdDefaulted})`,
          }
        : outcome.sessionBead;
  }
  if (outcome.pickup != null) record.pickup = outcome.pickup;
  if (outcome.workspaceName != null) {
    record.workspaceName = workspaceSyncRecord(outcome.workspaceName);
  }
  if (outcome.tabTitle != null) {
    record.tabTitle = {
      detail: describeTabTitle(outcome.tabTitle),
      kind: outcome.tabTitle.kind,
    };
  }
  if (outcome.workspaceDescription != null) {
    record.workspaceDescription = {
      detail: describeWorkspaceDescription(outcome.workspaceDescription),
      kind: outcome.workspaceDescription.kind,
    };
  }
  if (outcome.statusFile != null) {
    record.statusFile = outcome.statusFile;
  }
  // home-base-ys9t7.9.1 B4: only a change or a failure is worth a field.
  if (outcome.cmuxLabels != null && outcome.cmuxLabels.kind !== 'current') {
    record.cmuxLabels = {
      detail: outcome.cmuxLabels.detail,
      kind: outcome.cmuxLabels.kind,
    };
  }
  // home-base-6n7my.2 D5: the same, so a chain that stays unknown can be traced.
  if (
    outcome.handoffNumber != null &&
    outcome.handoffNumber.kind !== 'current'
  ) {
    record.handoffNumber = {
      detail: outcome.handoffNumber.detail,
      kind: outcome.handoffNumber.kind,
    };
  }
  // home-base-ej8ag.5: a counted compaction, or why one was not counted.
  if (
    outcome.compactionIteration != null &&
    outcome.compactionIteration.kind !== 'current'
  ) {
    const it = outcome.compactionIteration;
    record.compactionIteration =
      it.kind === 'off'
        ? {detail: it.reason, kind: it.kind}
        : {detail: it.detail, kind: it.kind};
  }
  // home-base-ej8ag.5.2 I9: a recorded compaction the main transcript does
  // not show (a subagent's), so a future one can be traced.
  if (
    outcome.compactionIteration?.kind === 'current' &&
    (outcome.compactionIteration.unbacked ?? 0) > 0
  ) {
    record.compactionIteration = {
      detail: `${outcome.compactionIteration.unbacked ?? 0} recorded compaction(s) are not in the main transcript, so they do not count`,
      kind: 'current',
    };
  }
  // home-base-l2ejg.11: the same, so a chain that stays unnamed can be traced.
  if (
    outcome.chainName != null &&
    outcome.chainName.kind !== 'current' &&
    outcome.chainName.kind !== 'off'
  ) {
    record.chainName = {
      detail: outcome.chainName.detail,
      kind: outcome.chainName.kind,
    };
  }
  if (last.kind === 'applied') {
    record.threadId = last.threadId;
    record.created = last.created;
    record.adopted = last.adopted;
    record.wrote = last.wrote;
    if (last.statusFailure != null) {
      record.statusFailure = describeBdFailure(last.statusFailure);
    }
  } else if (last.kind === 'bdFailed') {
    record.stage = last.stage;
    record.error = describeBdFailure(last.failure);
  } else if (last.kind === 'logUnreadable') {
    record.error = last.error;
  } else if (last.kind === 'private') {
    // home-base-bj5xm D3: the logged reason for the skip.
    record.private = last.reason;
  }
  return record;
}

/**
 * `thread capture --apply <sessionId>`: the detached child's entry point.
 *
 * ALWAYS RESOLVES 0 and never throws. Its stdio is ignored, so the run record
 * in capture.jsonl is where a failure is loud (K10 c). A bd failure is not
 * spooled anywhere else: the message log already holds every message, written
 * BEFORE any bd call (the D5 property), and the next turn's child — or the
 * backfill, whose transcript is newer than the bead's lastActivityAt — applies
 * it again from the log.
 */
export async function runThreadCaptureApply(
  options: ApplyOptions,
): Promise<number> {
  const env = options.env ?? process.env;
  const started = performance.now();
  // F2 (home-base-vzwbj.4.9): the hook always passes --cwd; a hand-run
  // `--apply` without it gets the current directory from the CLI, which says
  // so here, and the run record names it — rather than failing as "the hook
  // payload carried no cwd". Defaulted in the CLI only: a programmatic caller
  // with no cwd keeps null, so a test run from inside a real beads checkout
  // can never file a bead there by accident.
  const cwdDefaulted =
    options.cwdDefaulted === true && options.cwd != null ? options.cwd : null;
  const cwd = options.cwd ?? null;
  let outcome: CaptureApplyOutcome | {error: string; kind: 'threw'};
  try {
    // The session-bead knob is read HERE, from the session's cwd, unless the
    // caller pinned it: the hook only spawns this child when capture is on,
    // so on top of that this is the raw sessionBeads switch.
    const sessionBeads =
      options.sessionBeads ??
      resolveThreadConfig({cwd: cwd ?? undefined, env}).sessionBeads;
    const nameWorkspaces =
      options.nameWorkspaces ??
      (sessionBeads &&
        resolveThreadConfig({cwd: cwd ?? undefined, env}).nameWorkspaces);
    const autoPickup =
      options.autoPickup ??
      (sessionBeads &&
        resolveThreadConfig({cwd: cwd ?? undefined, env}).handoff.autoPickup);
    const chainNames =
      options.chainNames ??
      (nameWorkspaces &&
        resolveThreadConfig({cwd: cwd ?? undefined, env}).chainNames);
    // home-base-ej8ag.5 I1: the compaction switch, any role.
    const compactIteration =
      options.compactIteration ??
      (sessionBeads &&
        resolveThreadConfig({cwd: cwd ?? undefined, env}).handoff.compact);
    outcome = await applyCapture({
      ...options,
      autoPickup,
      chainNames,
      compactIteration,
      cwd,
      nameWorkspaces,
      sessionBeads,
    });
  } catch (error) {
    outcome = {error: probeErrorMessage(error), kind: 'threw'};
  }
  const elapsedMs = Math.round(performance.now() - started);
  try {
    mkdirSync(captureLocksDir(env), {recursive: true});
    appendFileSync(
      captureRunLogPath(env),
      `${JSON.stringify(captureRunRecord(options.sessionId, outcome, elapsedMs, new Date(), options.hookElapsedMs ?? null, options.contextLineMs ?? null, cwdDefaulted))}\n`,
    );
  } catch {
    // Nowhere left to say it: stdio is ignored. The message log still holds
    // the message, and the next run applies it.
  }
  return 0;
}
