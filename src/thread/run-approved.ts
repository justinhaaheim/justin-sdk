/**
 * `thread run-approved --ask <id> --run '<command>'` (home-base-vy95a.17.1,
 * design D1 to D4 on that bead): run the one exact command Justin approved by
 * typing its question id and yes in any of his conversations.
 *
 * The checks, in order; any failure refuses with exit 3, a one-line reason on
 * stderr, and runs nothing:
 *   1. The knob componentConfig.thread.runApproved.enabled is on. Not a
 *      subagent (agentId; see the limit below). The session id comes from
 *      the environment only: there is no --session flag.
 *   2. The question is one of THIS session's questions, open or closed (the
 *      mayor's relay closes it before the session acts), form approve, with a
 *      `Run:` line byte-equal to --run.
 *   3. The ask proof (run-approved-proof.ts findAskProof): this session's own
 *      `thread ask --approve --run` call, from its transcript or a
 *      predecessor's in its handoff chain.
 *   4. The approval proof (findApprovalProof): his plain yes naming the id,
 *      typed after the ask, in any of his main transcripts.
 *   5. The question has no `run-used` label. Then the label is added and, if
 *      the question is still open, it is closed with `answer: yes (verified in
 *      session <sid>, <timestamp>)`. A failed write refuses.
 *   6. `sh -c '<command>'` in the cwd, stdio inherited. The last stderr line
 *      is `thread run-approved: ran, exit <n>`.
 *
 * Exit: 0 ran and succeeded · 1 ran and failed · 2 usage · 3 refused,
 * nothing ran. `--dry-run` does checks 1 to 4, prints each proof's file and
 * line, writes nothing and runs nothing (exit 0 verified, 3 refused).
 *
 * A subagent cannot be told from its parent by a command: its environment is
 * the parent's (pkg/justin-sdk CLAUDE.md, measured 2026-10-29). Only a hook
 * payload carries agent_id, so `agentId` is refused when a caller passes it
 * (as `fileAsk` does), and the CLI path has none to pass. That is a stated
 * limit in --help.
 */

import type {BrIssue} from '../beads/br';
import type {EnvLike} from './paths';

import {spawnSync} from 'node:child_process';
import {realpathSync} from 'node:fs';

import {brClose, brUpdate, describeBrFailed} from '../beads/br';
import {
  ASK_LABEL,
  parseAsk,
  QUESTION_BEAD_TYPE,
  RUN_USED_LABEL,
} from './ask-format';
import {backLinkOf} from './chain-step';
import {resolveThreadConfig} from './config';
import {CHAIN_WALK_LIMIT, realChainReaders} from './handoff-chain';
import {listPositionRefusal, parseShortId, questionIdOf} from './question-ids';
import {
  type ApprovalProof,
  type AskProof,
  findApprovalProof,
  findAskProof,
} from './run-approved-proof';
import {resolveSession, SID_LABEL_PREFIX} from './session-bead';
import {sessionBeadsLabelled} from './session-select';

export interface RunApprovedOptions {
  /** A hook payload's agent_id: refused (check 1). The CLI has none. */
  agentId?: null | string;
  /** `--ask`: `Q<n>`, `BD<n>`, or the question's bead id. */
  ask: string;
  cwd?: string;
  dryRun: boolean;
  env?: EnvLike;
  /** Runs the approved command; tests may inject one. Returns its exit code. */
  execute?: (command: string, cwd: string) => number;
  /** D1: where the proofs are read. The CLI passes approvalTranscriptsRoot(). */
  root: string;
  /** `--run`, exactly as typed. */
  run: string;
}

export interface RunApprovedResult {
  exitCode: 0 | 1 | 2 | 3;
  /** Lines for stderr; stdout belongs to the command. */
  stderr: string[];
}

const NAME = 'thread run-approved';

function refused(reason: string): RunApprovedResult {
  return {
    exitCode: 3,
    stderr: [`${NAME}: refused: ${reason}. Nothing was run.`],
  };
}

/** The question `--ask` names among this session's questions, open or closed. */
function pickQuestion(
  ask: string,
  questions: readonly {db: string; issue: BrIssue}[],
):
  | {db: string; issue: BrIssue; kind: 'found'}
  | {kind: 'refused'; reason: string} {
  const short = parseShortId(ask);
  if (short?.kind === 'listPosition') {
    return {kind: 'refused', reason: listPositionRefusal(short.text)};
  }
  const matches = questions.filter((entry) => {
    if (short == null) return entry.issue.id === ask;
    const id = questionIdOf(entry.issue.labels);
    return id.kind === 'one' && id.number === short.number;
  });
  const [only] = matches;
  if (only != null && matches.length === 1) return {...only, kind: 'found'};
  if (matches.length > 1) {
    return {
      kind: 'refused',
      reason: `${ask} names ${matches.length} questions of this session (${matches.map((m) => m.issue.id).join(', ')})`,
    };
  }
  return {
    kind: 'refused',
    reason: `${ask} is not one of this session's questions`,
  };
}

/**
 * This session and its predecessors, newest first, from the `continues:` and
 * `sid:` labels. A link that cannot be read ends the walk with the reason, so
 * the caller can say it when the proof is not in the sessions it did read.
 */
function chainSessionIds(input: {
  bead: BrIssue;
  cwd: string;
  db: string;
  env: EnvLike;
  sessionId: string;
}): {ids: string[]; stopped: null | string} {
  const ids = [input.sessionId];
  const readers = realChainReaders({
    cwd: input.cwd,
    env: input.env,
    fallbackDbs: [input.db],
  });
  let labels: readonly string[] = input.bead.labels;
  const seen = new Set<string>([input.bead.id]);
  for (let step = 0; step < CHAIN_WALK_LIMIT; step++) {
    const back = backLinkOf(labels);
    if (back.kind === 'root') return {ids, stopped: null};
    if (back.kind === 'twoPredecessors') {
      return {ids, stopped: `a session bead names two predecessors`};
    }
    if (seen.has(back.id))
      return {ids, stopped: `the chain loops at ${back.id}`};
    seen.add(back.id);
    const shown = readers.showBead(back.id);
    if (shown.kind !== 'found') {
      return {ids, stopped: `predecessor ${back.id}: ${shown.reason}`};
    }
    const sids = shown.labels.filter((l) => l.startsWith(SID_LABEL_PREFIX));
    const [sid] = sids;
    if (sid == null || sids.length !== 1) {
      return {
        ids,
        stopped: `predecessor ${back.id} has ${sids.length} sid: labels`,
      };
    }
    ids.push(sid.slice(SID_LABEL_PREFIX.length));
    labels = shown.labels;
  }
  return {
    ids,
    stopped: `the chain is longer than ${CHAIN_WALK_LIMIT} sessions`,
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function proofLines(
  question: {issue: BrIssue; number: number},
  run: string,
  asked: Extract<AskProof, {kind: 'found'}>,
  approved: Extract<ApprovalProof, {kind: 'found'}>,
): string[] {
  return [
    `  question:  Q${question.number} (${question.issue.id}) ${JSON.stringify(question.issue.title)}`,
    `  command:   ${run}`,
    `  asked:     ${asked.path} line ${asked.line} (result line ${asked.resultLine}), ${iso(asked.at)}`,
    `  approved:  ${approved.path} line ${approved.line}, ${iso(approved.at)}, session ${approved.sessionId}: ${JSON.stringify(approved.text.slice(0, 80))}`,
  ];
}

function realExecute(command: string, cwd: string): number {
  // home-base-vy95a.17.3 criterion 5: by absolute path, so $PATH cannot swap it.
  const result = spawnSync('/bin/sh', ['-c', command], {
    cwd,
    stdio: 'inherit',
  });
  if (result.error != null) return 127;
  return result.status ?? 1;
}

/** The whole command, minus process exit. */
export function runApproved(options: RunApprovedOptions): RunApprovedResult {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  // Check 1.
  const config = resolveThreadConfig({cwd, env});
  if (!config.runApproved.enabled) {
    const source = config.runApproved.enabledSource;
    const state =
      source === 'default'
        ? 'is not set (default false)'
        : `is false in the ${source} config`;
    const problems =
      config.problems.length > 0
        ? ` Config problems: ${config.problems.join(' ')}`
        : '';
    return refused(
      `componentConfig.thread.runApproved.enabled ${state} for ${config.projectRoot}.${problems}`,
    );
  }
  if (options.agentId != null && options.agentId !== '') {
    return refused(
      `this is a subagent (agent_id=${options.agentId}); only the session that asked may run an approved command`,
    );
  }
  const sessionId = env.CLAUDE_CODE_SESSION_ID ?? '';
  if (sessionId === '') {
    return refused('no session id: CLAUDE_CODE_SESSION_ID is not set');
  }

  // Check 2.
  const resolution = resolveSession({env, sessionId});
  if (resolution.kind !== 'found') {
    return refused(
      resolution.kind === 'checkoutMissing'
        ? `this session's beads live in ${resolution.checkoutPath}, which no longer exists`
        : `no session bead for ${sessionId}: ${resolution.reason}`,
    );
  }
  const listed = sessionBeadsLabelled(
    resolution,
    {all: true, label: ASK_LABEL, types: [QUESTION_BEAD_TYPE]},
    env,
  );
  if (listed.problems.length > 0) {
    return refused(
      `this session's questions could not all be read: ${listed.problems.join('; ')}`,
    );
  }
  const picked = pickQuestion(options.ask.trim(), listed.issues);
  if (picked.kind === 'refused') return refused(picked.reason);
  const {issue} = picked;
  const id = questionIdOf(issue.labels);
  if (id.kind !== 'one') {
    return refused(
      `${issue.id} has no id like Q107${id.kind === 'bad' ? ` (${id.reason})` : ''}, and only such an id can approve it`,
    );
  }
  const parsed = parseAsk(issue.description);
  if (!parsed.ok) {
    return refused(`${issue.id} is not in the ask format: ${parsed.reason}`);
  }
  if (parsed.ask.form !== 'approve') {
    return refused(
      `Q${id.number} is a ${parsed.ask.form} question, not approve`,
    );
  }
  if (parsed.ask.run == null) {
    return refused(`Q${id.number} has no Run: line, so it approves no command`);
  }
  if (parsed.ask.run !== options.run) {
    return refused(
      `--run differs from the command Q${id.number} asks to approve (${JSON.stringify(parsed.ask.run)})`,
    );
  }

  // Check 3.
  let cwdReal: string;
  try {
    cwdReal = realpathSync(cwd);
  } catch (error) {
    return refused(
      `the current directory cannot be resolved: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const chain = chainSessionIds({
    bead: resolution.bead,
    cwd,
    db: resolution.db,
    env,
    sessionId,
  });
  const asked = findAskProof({
    cwdReal,
    question: {beadId: issue.id, number: id.number, run: options.run},
    root: options.root,
    sessionIds: chain.ids,
  });
  if (asked.kind === 'refused') {
    return refused(
      chain.stopped == null
        ? asked.reason
        : `${asked.reason} (the handoff chain was read only this far: ${chain.stopped})`,
    );
  }

  // Check 4.
  const approved = findApprovalProof({
    after: asked.at,
    number: id.number,
    root: options.root,
  });
  if (approved.kind === 'refused') return refused(approved.reason);

  const question = {issue, number: id.number};
  if (options.dryRun) {
    return {
      exitCode: 0,
      stderr: [
        `${NAME}: verified (dry run): nothing was written and nothing was run.`,
        ...proofLines(question, options.run, asked, approved),
      ],
    };
  }

  // Check 5.
  if (issue.labels.includes(RUN_USED_LABEL)) {
    return refused(
      `Q${id.number} was already used to run its command (label ${RUN_USED_LABEL})`,
    );
  }
  const target = {db: picked.db, env};
  const marked = brUpdate(target, issue.id, {addLabels: [RUN_USED_LABEL]});
  if (marked.kind === 'failed') {
    return refused(
      `the ${RUN_USED_LABEL} label could not be written: ${describeBrFailed(marked)}`,
    );
  }
  if (issue.status !== 'closed') {
    const closed = brClose(
      target,
      issue.id,
      `answer: yes (verified in session ${approved.sessionId}, ${iso(approved.at)})`,
    );
    if (closed.kind === 'failed') {
      return refused(
        `Q${id.number} could not be closed as answered: ${describeBrFailed(closed)}`,
      );
    }
  }

  // Check 6.
  const before = [
    `${NAME}: verified; running it once.`,
    ...proofLines(question, options.run, asked, approved),
  ];
  for (const line of before) console.error(line);
  const code = (options.execute ?? realExecute)(options.run, cwd);
  return {
    exitCode: code === 0 ? 0 : 1,
    stderr: [`${NAME}: ran, exit ${code}`],
  };
}

/**
 * home-base-vy95a.17.3 criterion 2 (finding F7): yargs reads
 * `--dry-run=false`, `--dry-run false` and `--no-dry-run` as "not a dry run",
 * so a call that looks like a preview would run the command. Only a bare
 * `--dry-run` is a dry run; every other spelling is refused before yargs is
 * trusted, read from the raw arguments. The camelCase spellings yargs also
 * accepts are refused the same way.
 */
export function dryRunFormProblem(raw: readonly string[]): null | string {
  for (const [index, arg] of raw.entries()) {
    if (arg === '--') break;
    const flag = /^--(?:no-)?dry-?run(?:=|$)/i.exec(arg);
    if (flag == null) continue;
    const next = raw[index + 1];
    const bare = arg === '--dry-run' && next !== 'true' && next !== 'false';
    if (!bare) {
      return `${JSON.stringify(arg)}${arg === '--dry-run' ? ` ${next ?? ''}` : ''} is refused: only a bare --dry-run is a dry run`;
    }
  }
  return null;
}

/** Usage problems (exit 2), from the parsed flags. Null when usable. */
export function runApprovedUsage(argv: {
  ask: unknown;
  run: unknown;
  session: unknown;
}): null | string {
  if (argv.session !== undefined) {
    return '--session is not taken: the session id comes from the environment only';
  }
  if (Array.isArray(argv.ask) || Array.isArray(argv.run)) {
    return '--ask and --run are each given once';
  }
  if (typeof argv.ask !== 'string' || argv.ask.trim() === '') {
    return '--ask <question id> is required, as in --ask Q255';
  }
  if (typeof argv.run !== 'string' || argv.run === '') {
    return "--run '<command>' is required: the exact command the question names";
  }
  return null;
}
