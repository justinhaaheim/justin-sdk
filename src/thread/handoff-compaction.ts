/**
 * `thread handoff` by compaction (home-base-13h2s.7.9, epic home-base-13h2s.7
 * D3c). Justin, 2026-12-01: "This should really be totally transparent to the
 * agent: they get to the end of their session, run the handoff command, and
 * then assuming it doesn't fail they don't have to worry about HOW the handoff
 * actually happens."
 *
 * With componentConfig.thread.handoff.compact on, in every top-level session
 * whose bead can be read, `thread handoff` (no --to) comes here instead of
 * opening a tab. Until home-base-5igc3.68.1 (2026-12-13) only a session whose
 * bead carried session-role:mayor did. It:
 *   1. notes "handed off by compaction — <note>" on the session bead. No
 *      handed-off label: this session is the one that continues, so its status
 *      must not read "awaiting a successor";
 *   2. builds the handoff block, prints it (the summary is written from the
 *      transcript) and saves it to <threads state dir>/handoffs/<id>.md;
 *   3. writes the compaction request <threads state dir>/compactions/<id>.json
 *      that the compact-handoff mod (home-base mods/compact-handoff) acts on
 *      when the turn ends: the summary instructions (the guidance plus the
 *      note, as the PreCompact hook builds them), the continue prompt, and the
 *      command that picks up after it;
 *   4. when the mod has not recorded that it loaded in this session
 *      (<threads state dir>/compactions/mod/<id>.json), nothing will start the
 *      compaction, so it files the P0 `--do` question asking Justin to type
 *      /compact, and the summary says why;
 *   5. exits 0 with the summary headed "🤝 **Handed off by compaction**".
 * It never types into a tab, never calls cmux and never starts claude.
 *
 * THE GATE (home-base-5igc3.68.5 D8). Before step 1, compactionRoute
 * (handoff-successor.ts) runs the handoff gate's chain-level checks for a
 * session WITHOUT session-role:mayor (runCompactionGate in handoff-gate.ts):
 * the kill switch, usage, the pacing hold, the unattended count (the chain
 * walk plus this session's compactions since Justin last typed in it,
 * compaction-unattended.ts) and the spend quota. A session that keeps
 * compacting keeps working, so without it an unattended chain would get past
 * every limit a tab handoff meets. A refusal is exit 3 and a deferral exit 4,
 * ended as on the tab path: no step below runs. The tab-only checks (the
 * guard, the launch record, the cmux pane, the live sessions) never apply,
 * because a compaction opens nothing. A mayor's route runs no gate: Justin
 * attends the mayor.
 *
 * D9 (home-base-5igc3.68.5): a session that is not a mayor, where the mod has
 * not recorded that it loaded, never comes here: compactionRoute sends it to
 * the tab path, as before home-base-5igc3.68.1. So step 4, the question for
 * a mod that has not loaded, is asked of a mayor only.
 */

import type {OutputStyle} from '../cli-style';
import type {
  ChainLevelFacts,
  CompactionGateResult,
  HandoffGateLimits,
  HandoffRefusalReason,
} from './handoff-gate';
import type {HandoffNumber} from './handoff-number';
import type {ThreadHandoffResult} from './handoff-successor';
import type {HandoffBlockFile} from './handoff-summary';
import type {EnvLike} from './paths';
import type {HandoffRequestCount} from './session-handoff';
import type {FoundSession} from './session-select';

import {existsSync, mkdirSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

import {saysBeadsLocked} from '../beads/br';
import {sdkRun} from '../sdk-invocation';
import {oneLine} from './ask-format';
import {
  buildCompactGuidance,
  COMPACT_KNOB_PATH,
  COMPACT_QUESTION,
  compactionsDir,
  preparedStatePath,
  readCompactGuidanceTemplate,
} from './compact';
import {focusRootOfCheckout} from './focus-command';
import {handoffDeferralMessage} from './handoff-gate';
import {handoffSummary} from './handoff-summary';
import {threadsStateDir} from './paths';

/** The request's kind; the mod refuses a file without it (mods/compact-handoff/hooks/decide.ts). */
export const COMPACTION_REQUEST_KIND = 'compaction-request';

/** The command the session runs after the compaction. */
export const COMPACT_DONE_COMMAND = sdkRun('thread compact --done');

/**
 * How the session must run the done command (home-base-13h2s.7.12, option a).
 * Live run 20261202T071108Z: a sandboxed `thread compact --done` could not
 * read the main beads database ("SQLITE_PROTOCOL: locking protocol") and
 * refused twice, so nothing was recorded as continued. The mod's failure
 * prompt carries the same words (DONE_SANDBOX_OFF in
 * mods/compact-handoff/hooks/decide.ts, which imports nothing; a test in
 * scripts/compact-handoff-mod.test.ts holds the two equal).
 */
export const COMPACT_DONE_SANDBOX_OFF =
  'with the sandbox off (it reads and writes the beads database, which the sandbox can refuse with SQLITE_PROTOCOL)';

/** What the mod submits once the compaction is done: it starts the next turn. */
export const COMPACTION_CONTINUE_PROMPT = `Compaction finished: run \`${COMPACT_DONE_COMMAND}\` ${COMPACT_DONE_SANDBOX_OFF}, then carry on.`;

/** What exit 0 tells the session (the handoff rule's exit-0 text fits it). */
export const COMPACTION_HANDOFF_NEXT =
  'Next: end your turn now. Your final message is the handoff summary below, as printed, in place of the status block, and nothing else: no block file to send. Start no new work. This session is not replaced: when this turn ends, this tab compacts, and a message then asks this session to run `thread compact --done` and carry on.';

/** <threads state dir>/compactions/mod/<session id>.json: the mod loaded here. */
export function modMarkerPath(env: EnvLike, sessionId: string): string {
  return join(compactionsDir(env), 'mod', `${sessionId}.json`);
}

/** The request file, as the mod reads it. */
export interface CompactionRequestFile {
  /** The P0 question to Justin, when one was filed. */
  askId: null | string;
  checkout: null | string;
  compactedAt: null;
  continuePrompt: string;
  doneCommand: string;
  failedAt: null;
  instructions: string;
  kind: typeof COMPACTION_REQUEST_KIND;
  note: null | string;
  /** When `thread handoff` asked for the compaction. */
  preparedAt: string;
  requestedBy: 'thread handoff';
  sessionId: string;
}

type Written = {ok: false; reason: string} | {ok: true};

/** Everything that writes or reads outside this module, injectable for tests. */
export interface CompactionHandoffDeps {
  appendBeadNote(input: {
    beadId: string;
    db: string;
    env: EnvLike;
    existing: null | string;
    now: Date;
    text: string;
  }): Promise<Written>;
  buildBlock(input: {
    cwd: string;
    env: EnvLike;
    note: null | string;
    now: Date;
    sessionBeadId: string;
    sessionId: string;
  }): Promise<
    | {ok: false; reason: string}
    | {ok: true; requests: HandoffRequestCount; text: string}
  >;
  fileQuestion(input: {
    context: string[];
    cwd: string;
    env: EnvLike;
    sessionId: string;
  }): Promise<
    {id: string; ok: true; shortId: null | string} | {ok: false; reason: string}
  >;
  /** Whether the compact-handoff mod recorded that it loaded in this session. */
  modLoaded(input: {env: EnvLike; sessionId: string}): boolean;
  saveBlock(path: string, block: string): HandoffBlockFile;
  writeRequest(path: string, request: CompactionRequestFile): Written;
}

export function writeRequestFile(
  path: string,
  request: CompactionRequestFile,
): Written {
  try {
    mkdirSync(dirname(path), {recursive: true});
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(request, null, 2)}\n`);
    renameSync(temporary, path);
    return {ok: true};
  } catch (error) {
    return {
      ok: false,
      reason: `${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function realCompactionHandoffDeps(): Promise<CompactionHandoffDeps> {
  const {realCompactDeps} = await import('./compact');
  const {saveHandoffBlock} = await import('./handoff-successor');
  return {
    appendBeadNote: async (input) =>
      await realCompactDeps.appendBeadNote(input),
    async buildBlock(input) {
      const {handoffBlock} = await import('./session-handoff');
      return await handoffBlock({...input, blockStatus: {kind: 'compaction'}});
    },
    fileQuestion: async (input) => await realCompactDeps.fileQuestion(input),
    modLoaded: (input) => existsSync(modMarkerPath(input.env, input.sessionId)),
    saveBlock: saveHandoffBlock,
    writeRequest: writeRequestFile,
  };
}

/** The question's context when nothing will start the compaction. */
export function compactionQuestionContext(reason: string): string[] {
  return [
    `Why: ${reason}.`,
    'Step 1: Type `/compact` in this tab, with no text after it. The summary instructions come from the PreCompact hook.',
    `Step 2: After the compaction, send any message (for example \`continue\`); the session then runs \`${COMPACT_DONE_COMMAND}\`.`,
  ];
}

export interface CompactionHandoffInput {
  chain: null | string;
  cwd: string;
  deps: CompactionHandoffDeps;
  env: EnvLike;
  note: null | string;
  now: Date;
  own: HandoffNumber;
  session: FoundSession;
  style: OutputStyle;
}

/** The compaction path of `thread handoff` (see the header). */
export async function handOffByCompaction(
  input: CompactionHandoffInput,
): Promise<ThreadHandoffResult> {
  const {cwd, deps, env, now, session} = input;
  const sessionId = session.sessionId;
  const note =
    input.note == null || oneLine(input.note) === ''
      ? null
      : oneLine(input.note);

  const template = readCompactGuidanceTemplate();
  if (!template.ok) {
    return {
      exitCode: 2,
      launch: null,
      lines: [
        `thread handoff: refused: the compaction guidance could not be read, so nothing was written: ${template.reason}`,
      ],
    };
  }

  // 1. The bead note: the first write. Nothing else is written when it fails.
  const noted = await deps.appendBeadNote({
    beadId: session.bead.id,
    db: session.db,
    env,
    existing: session.bead.notes,
    now,
    text:
      note == null
        ? 'handed off by compaction'
        : `handed off by compaction — ${note}`,
  });
  if (!noted.ok) {
    return saysBeadsLocked(noted.reason)
      ? {
          exitCode: 4,
          launch: null,
          lines: [handoffDeferralMessage('beadsLocked', noted.reason)],
        }
      : {
          exitCode: 1,
          launch: null,
          lines: [
            `thread handoff: failed: the session was NOT marked handed off by compaction, and nothing else was written: ${noted.reason}`,
          ],
        };
  }

  const failures: string[] = [];
  // 2. The block, printed and saved.
  const block = await deps.buildBlock({
    cwd,
    env,
    note,
    now,
    sessionBeadId: session.bead.id,
    sessionId,
  });
  if (!block.ok) failures.push(block.reason);
  const blockPath = join(threadsStateDir(env), 'handoffs', `${sessionId}.md`);
  const blockFile = deps.saveBlock(blockPath, block.ok ? block.text : '');

  // 4 before 3: the question id goes into the request.
  /** `id` is what Justin sees (Q123); `beadId` goes into the request. */
  let question: null | {beadId: string; id: string; reason: string} = null;
  const modLoaded = deps.modLoaded({env, sessionId});
  const filePlainQuestion = async (reason: string): Promise<void> => {
    const asked = await deps.fileQuestion({
      context: compactionQuestionContext(reason),
      cwd,
      env,
      sessionId,
    });
    if (asked.ok) {
      question = {beadId: asked.id, id: asked.shortId ?? asked.id, reason};
    } else {
      failures.push(
        `nothing will start the compaction (${reason}), and the question asking Justin to type /compact was NOT filed: ${asked.reason}`,
      );
    }
  };
  if (!modLoaded) {
    await filePlainQuestion(
      `the compact-handoff mod has not recorded that it loaded in this session (${modMarkerPath(env, sessionId)} is missing), so nothing starts the compaction by itself`,
    );
  }

  // 3. The request the mod acts on.
  const requestPath = preparedStatePath(env, sessionId);
  const written = deps.writeRequest(requestPath, {
    askId: question == null ? null : (question as {beadId: string}).beadId,
    checkout: session.checkoutPath ?? null,
    compactedAt: null,
    continuePrompt: COMPACTION_CONTINUE_PROMPT,
    doneCommand: COMPACT_DONE_COMMAND,
    failedAt: null,
    instructions: buildCompactGuidance({note, template: template.text}),
    kind: COMPACTION_REQUEST_KIND,
    note,
    preparedAt: now.toISOString(),
    requestedBy: 'thread handoff',
    sessionId,
  });
  if (!written.ok) {
    failures.push(
      `the compaction request was NOT written, so the mod will not compact this session: ${written.reason}`,
    );
    if (question == null) {
      await filePlainQuestion('the compaction request could not be written');
    }
  }

  const filed = question as null | {beadId: string; id: string; reason: string};
  const askedJustin =
    filed == null ? null : {id: filed.id, reason: filed.reason};
  const summary = handoffSummary(
    {
      blockFile,
      chain: input.chain,
      focusRoot: focusRootOfCheckout(session.checkoutPath ?? null),
      own: input.own,
      requests: block.ok
        ? block.requests
        : {kind: 'unknown', reason: block.reason},
      sessionBeadId: session.bead.id,
      tab: {kind: 'compaction', question: askedJustin},
    },
    input.style,
  );
  const lines = [
    ...(block.ok ? [block.text, ''] : []),
    ...(blockFile.kind === 'failed'
      ? [
          `⚠️ The handoff block could NOT be saved to ${blockFile.path}: ${blockFile.reason}`,
          '',
        ]
      : []),
    ...failures.map((failure) => `⚠️ ${failure}`),
    ...(failures.length > 0 ? [''] : []),
    COMPACTION_HANDOFF_NEXT,
    '',
    summary,
  ];
  return {exitCode: failures.length > 0 ? 1 : 0, launch: null, lines};
}

/**
 * The compaction gate's checks in its order (runCompactionGate), each with the
 * refusals it gives, for the dry run's account of which ran.
 */
const GATE_STEPS: readonly {
  name: string;
  reasons: readonly HandoffRefusalReason[];
}[] = [
  {name: 'kill switch', reasons: ['killSwitch']},
  {name: 'usage', reasons: ['usageUnknown', 'usageHigh']},
  {name: 'pacing hold', reasons: ['paceUnknown', 'paceHold']},
  {
    name: 'unattended count',
    reasons: ['chainUnknown', 'tooManyUnattendedHandoffs'],
  },
  {
    name: 'spend quota',
    reasons: [
      'quotaUnknown',
      'quotaChainSpent',
      'quotaProjectSpent',
      'quotaWeekFloor',
    ],
  },
];

/** What the usage check found, when the gate passed. */
function usageWords(usage: ChainLevelFacts['usage']): string {
  if ('skipped' in usage) return `not run: ${usage.skipped}`;
  if ('unknown' in usage) {
    return `⚠️ unknown, and a real run hands off anyway (usage.onUnknown is allow): ${usage.unknown}`;
  }
  return `the week at ${usage.weekPercent} %, ${usage.sessionPercent == null ? 'no 5-hour window shown' : `the 5-hour window at ${usage.sessionPercent} %`}, sampled ${usage.sampledAt} (${Math.round(usage.ageMinutes)} min old): under the ceilings`;
}

/**
 * home-base-5igc3.68.5: the dry run's gate lines: which checks ran and what
 * each found, as the tab path's dry run reports its gate.
 */
export function compactionGateLines(
  gate: CompactionGateResult | null,
  limits: Pick<HandoffGateLimits, 'maxUnattendedHandoffs' | 'usage'>,
): string[] {
  if (gate == null) {
    return [
      '- Gate: none. A mayor’s handoff by compaction runs no gate: Justin attends the mayor.',
    ];
  }
  const paceOn = limits.usage.paceHold === true;
  const steps = GATE_STEPS.filter(
    (step) => step.name !== 'pacing hold' || paceOn,
  );
  const header = `- Gate: the chain-level checks, in order: ${steps.map((step) => step.name).join(', ')}${paceOn ? '' : ' (the pacing hold is off: usage.paceHold is not true)'}. The tab-only checks do not apply, because a compaction opens nothing: the session guard and its pass, the launch record, the cmux pane and ping, and the live sessions.`;
  if (gate.kind !== 'pass') {
    // The only deferral this gate gives is a locked beads database, met by
    // the chain walk.
    const at =
      gate.kind === 'refused'
        ? steps.findIndex((step) => step.reasons.includes(gate.reason))
        : steps.findIndex((step) => step.name === 'unattended count');
    const verb = gate.kind === 'refused' ? 'refuse' : 'defer';
    return [
      header,
      ...steps.map((step, index) => {
        if (index < at) return `  - ${step.name}: passed`;
        if (index === at) {
          return `  - ${step.name}: a real run would ${verb} (exit ${gate.kind === 'refused' ? 3 : 4}): ${gate.reason}: ${gate.detail}`;
        }
        return `  - ${step.name}: not reached`;
      }),
      // A deferral from a step this list does not name (a locked database).
      ...(at === -1
        ? [`  - a real run would ${verb}: ${gate.reason}: ${gate.detail}`]
        : []),
    ];
  }
  const {chain, compactions, usage} = gate.facts;
  const handoffs = chain.kind === 'counted' ? chain.unattendedHandoffs : 0;
  const compacted = compactions.kind === 'counted' ? compactions.count : 0;
  return [
    header,
    '  - kill switch: off',
    `  - usage: ${usageWords(usage)}`,
    ...(paceOn ? ['  - pacing hold: within the pace'] : []),
    `  - unattended count: ${handoffs} handoff${handoffs === 1 ? '' : 's'} in a row in the chain, plus ${compacted} compaction${compacted === 1 ? '' : 's'} of this session since Justin ${compactions.kind === 'counted' && compactions.since != null ? `last typed in it (${compactions.since})` : 'last typed in it (he never has)'}: ${handoffs + compacted}, under the limit of ${limits.maxUnattendedHandoffs}`,
    '  - spend quota: passed (it refuses only where its mode is enforce)',
    '- Gate result: passed',
  ];
}

/** The dry run: what a real call would do, with nothing written. */
export function compactionDryRunLines(input: {
  env: EnvLike;
  /** null: a mayor, whose route runs no gate. */
  gate: CompactionGateResult | null;
  limits: Pick<HandoffGateLimits, 'maxUnattendedHandoffs' | 'usage'>;
  modLoaded: boolean;
  session: FoundSession;
}): string[] {
  const {env, session} = input;
  const stopped = input.gate != null && input.gate.kind !== 'pass';
  return [
    '🔎 Dry run: nothing written',
    '',
    `- Hands off by compaction: ${COMPACT_KNOB_PATH} is on and this session's bead was read (every session, mayor or not).`,
    `- Session bead: ${session.bead.id}`,
    ...compactionGateLines(input.gate, input.limits),
    `- Request file: ${preparedStatePath(env, session.sessionId)}${stopped ? ' (a real run would not write it: the gate stops it)' : ''}`,
    `- The compact-handoff mod: ${input.modLoaded ? 'loaded in this session; it compacts this tab when the turn ends' : `NOT recorded as loaded (${modMarkerPath(env, session.sessionId)}): a real run files a P0 question asking Justin to type /compact (${COMPACT_QUESTION})`}`,
  ];
}
