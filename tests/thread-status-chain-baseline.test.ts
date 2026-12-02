/**
 * home-base-5igc3.4: the first status report of a session that continues
 * another shows only what changed since the last report Justin saw from its
 * handoff chain (D1), says when it cannot tell and folds P2 to P4 questions
 * when the full report went to a file (D4), and never calls a question that
 * left the report answered without a read that shows it (D3).
 *
 * The end-to-end fixtures are real: session A files its requests and
 * questions and pastes a report (the Stop hook marks it shown), session B
 * continues A through the real handoff pickup (pickUpHandoff), and B runs
 * `thread status`. Every test has its own $TMPDIR state and session ids, so
 * nothing reaches a real session. The walk's own cases are unit tests of
 * reportBaselineFor with injected readers.
 */

import type {StepBead, StepRead} from '../src/thread/chain-step';
import type {ReportSnapshot, SnapshotsRead} from '../src/thread/report-delta';
import type {Sandbox} from './sandbox';

import {
  afterEach,
  describe,
  expect,
  setDefaultTimeout,
  spyOn,
  test,
} from 'bun:test';
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join} from 'path';

import {runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {fileAsk} from '../src/thread/ask';
import {pickUpHandoff} from '../src/thread/handoff-pickup';
import {PART_ONE_RULE, PART_ONE_SEPARATOR} from '../src/thread/part-one';
import {
  CHANGED_MARK,
  CHANGES_ALL_SHOWN_FIRST,
  changesFoldedLine,
  NEW_MARK,
} from '../src/thread/report-delta';
import {reportBaselineFor} from '../src/thread/report-snapshots';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead} from '../src/thread/session-bead';
import {runThreadStatus} from '../src/thread/session-report';
import {selectSession} from '../src/thread/session-select';
import {runThreadStopCheck} from '../src/thread/stop-check';
import {captureWriteStdout} from './capture-stdout';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

// Each world makes many real br calls (about 2 s each alone).
setDefaultTimeout(120_000);

const A = '5c0a0000-1111-4222-8333-0000000000a1';
const B = '5c0a0000-1111-4222-8333-0000000000b2';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

function at(minute: number): Date {
  return new Date(Date.UTC(2030, 0, 1, 9, minute));
}

// ---------------------------------------------------------------------------
// End to end: A reports, B continues A through the real pickup
// ---------------------------------------------------------------------------

interface World {
  beadA: string;
  beadB: string;
  env: Record<string, string | undefined>;
  /** A's questions, by name. */
  q: {
    p0: string;
    p1: string;
    p2Named: string;
    p2Other: string;
    p2UnderR1: string;
    p3: string;
  };
  r1: string;
  r2: string;
  repo: string;
  sb: Sandbox;
  transcripts: Record<string, string>;
}

function envFor(w: World, session: string): Record<string, string | undefined> {
  return {...w.env, CLAUDE_CODE_SESSION_ID: session};
}

async function ask(
  w: World,
  session: string,
  priority: string,
  question: string,
  to: null | string,
): Promise<string> {
  const outcome = await fileAsk({
    approve: false,
    context: [`Context for ${question}`],
    cwd: w.repo,
    default: priority === '0' ? null : 'I keep going as planned.',
    do: false,
    env: envFor(w, session),
    header: null,
    options: [],
    priority,
    question,
    recommend: null,
    sessionId: null,
    to,
  });
  if (outcome.kind !== 'filed') throw new Error(`ask: ${outcome.kind}`);
  return outcome.id;
}

async function request(
  w: World,
  session: string,
  title: string,
): Promise<string> {
  const filed = await fileRequest({
    bead: null,
    cwd: w.repo,
    doneWhen: null,
    env: envFor(w, session),
    here: false,
    now: at(0),
    sessionId: null,
    title,
  });
  if (filed.kind !== 'filed') throw new Error(`request: ${filed.kind}`);
  return filed.id;
}

function sessionBead(w: World, session: string, text: string): string {
  const filed = ensureSessionBead({
    cwd: w.repo,
    env: envFor(w, session),
    firstPrompt: {at: at(0).toISOString(), text},
    now: at(0),
    sessionId: session,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  const dir = join(w.sb.path, 'projects', 'chain-repo');
  mkdirSync(dir, {recursive: true});
  const transcript = join(dir, `${session}.jsonl`);
  writeFileSync(
    transcript,
    `${JSON.stringify({
      cwd: w.repo,
      message: {content: text, role: 'user'},
      sessionId: session,
      timestamp: at(0).toISOString(),
      type: 'user',
    })}\n`,
  );
  w.transcripts[session] = transcript;
  return filed.beadId;
}

/**
 * Session A with two requests and six questions. R1 (untouched) holds a P2;
 * R2 holds the P0. The P1, two P2s and the P3 belong to no request, so no
 * printed request line names them.
 */
async function worldA(
  options: {compactQuestions?: boolean} = {},
): Promise<World> {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {
          enabled: true,
          sessionBeads: true,
          ...(options.compactQuestions === false
            ? {compactQuestions: false}
            : {}),
        },
      },
    }),
  );
  const env: Record<string, string | undefined> = {
    CHORES_STATE_DIR: join(sb.path, 'chores-state'),
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    HOME: join(sb.path, 'home'),
    // pkg CLAUDE.md, Gotchas: the runner's own launch variables, blanked.
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    PATH: process.env.PATH,
    VITALS_STATE_DIR: join(sb.path, 'vitals-state'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'chain-repo', {'README.md': '# chain\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const w: World = {
    beadA: '',
    beadB: '',
    env,
    q: {p0: '', p1: '', p2Named: '', p2Other: '', p2UnderR1: '', p3: ''},
    r1: '',
    r2: '',
    repo,
    sb,
    transcripts: {},
  };
  w.beadA = sessionBead(w, A, 'Bring the archive home');
  w.r1 = await request(w, A, 'Move the archive onto the new disk');
  w.r2 = await request(w, A, 'Write the restore runbook');
  w.q = {
    p0: await ask(w, A, '0', 'Which disk?', w.r2),
    p1: await ask(w, A, '1', 'Ship it on Friday?', null),
    p2Named: await ask(w, A, '2', 'Keep the old disk a week?', null),
    p2Other: await ask(w, A, '2', 'Rename the job?', null),
    p2UnderR1: await ask(w, A, '2', 'Copy the photos first?', w.r1),
    p3: await ask(w, A, '3', 'Gzip the output?', null),
  };
  return w;
}

interface Run {
  code: number;
  stderr: string;
  stdout: string;
}

async function status(
  w: World,
  session: string,
  now: Date,
  options: {changes?: boolean; message?: string; reportFile?: string} = {},
): Promise<Run> {
  const printed: string[] = [];
  const errors: string[] = [];
  const spy = captureWriteStdout((text) => printed.push(text));
  const errorSpy = spyOn(console, 'error').mockImplementation(
    (...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    },
  );
  try {
    const code = await runThreadStatus({
      changes: options.changes ?? false,
      cwd: w.repo,
      env: envFor(w, session),
      full: false,
      message: options.message ?? null,
      now,
      reportFile: options.reportFile ?? null,
      sessionId: null,
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    });
    return {code, stderr: errors.join('\n'), stdout: printed.join('\n')};
  } finally {
    spy.mockRestore();
    errorSpy.mockRestore();
  }
}

/** Part 1 as printed: the 🛑 line through the ♒ line. */
function block(out: string): string {
  const start = out.indexOf(PART_ONE_RULE);
  const end = out.indexOf(PART_ONE_SEPARATOR) + PART_ONE_SEPARATOR.length;
  return out.slice(start, end);
}

/** One numbered item of the block, up to the next item, note, heading or rule. */
function itemText(out: string, id: string): null | string {
  const lines = block(out).split('\n');
  const start = lines.findIndex(
    (line) => /^\d+\. /u.test(line) && line.includes(`(${id})`),
  );
  if (start < 0) return null;
  let end = start + 1;
  while (
    end < lines.length &&
    !/^(?:\d+\. |\*|---$|## |⚠️ )/u.test(lines[end] ?? '')
  ) {
    end += 1;
  }
  return lines.slice(start, end).join('\n').trimEnd();
}

function whole(out: string, id: string): boolean {
  return (itemText(out, id) ?? '').includes('Context for');
}

function oneLine(out: string, id: string): boolean {
  const item = itemText(out, id);
  return item != null && !item.includes('\n');
}

/** A's turn ended at `minute` with its report pasted (the Stop hook marks it shown). */
async function aPastesReport(w: World, minute: number): Promise<void> {
  const out = await status(w, A, at(minute - 2));
  expect(out.code).toBe(0);
  const result = runThreadStopCheck({
    env: envFor(w, A),
    now: at(minute),
    stdin: JSON.stringify({
      cwd: w.repo,
      hook_event_name: 'Stop',
      last_assistant_message: `${block(out.stdout)}\n\n## Deviations\n\n- none`,
      session_id: A,
      stop_hook_active: false,
      transcript_path: w.transcripts[A],
    }),
  });
  expect(result.exitCode).toBe(0);
  appendFileSync(
    w.transcripts[A] ?? '',
    `${JSON.stringify({subtype: 'turn_duration', timestamp: at(minute).toISOString(), type: 'system'})}\n`,
  );
}

/** B's session bead, then the real handoff pickup from A. */
async function bContinuesA(w: World): Promise<void> {
  w.beadB = sessionBead(w, B, 'the next session');
  const selected = selectSession({
    env: envFor(w, B),
    selector: null,
    sessionIdOption: B,
  });
  if (selected.kind !== 'found') throw new Error(selected.kind);
  const picked = await pickUpHandoff(
    {
      cwd: w.repo,
      env: envFor(w, B),
      predecessorBeadId: w.beadA,
      successor: {beadId: w.beadB, db: selected.session.db, sessionId: B},
    },
    {syncNames: () => Promise.resolve(null)},
  );
  if (picked.kind !== 'picked-up') throw new Error(JSON.stringify(picked));
}

function reportPath(w: World, name: string): string {
  return join(w.sb.path, name);
}

function qid(out: string, id: string): string {
  const match = /\[(Q\d+)\]/u.exec(itemText(out, id) ?? '');
  if (match?.[1] == null) throw new Error(`no Q id for ${id}`);
  return match[1];
}

describe('a successor first report compares with the last report seen from its chain (D1)', () => {
  test('only what changed since A last report: a carried untouched request and P2 are counted, a moved stage is changed, a new question is new, the P0 is whole', async () => {
    const w = await worldA();
    await aPastesReport(w, 3);
    await bContinuesA(w);
    // In B's first turn: R2 reaches a stage, B files a new question.
    expect(
      runBr(w.repo, ['update', w.r2, '--add-label', 'stage:code-done']).ok,
    ).toBe(true);
    const fresh = await ask(w, B, '3', 'Use zstd instead?', null);
    const full = await status(w, B, at(9));
    const changes = await status(w, B, at(9), {changes: true});
    expect(changes.code).toBe(0);
    const out = changes.stdout;

    // Not `first`: the chain gave a last report.
    expect(out).not.toContain(CHANGES_ALL_SHOWN_FIRST);
    expect(out).not.toContain('Nothing is marked new or changed');
    // The carried, untouched R1 is not shown and is counted.
    expect(itemText(full.stdout, w.r1)).not.toBeNull();
    expect(itemText(out, w.r1)).toBeNull();
    expect(block(out)).toContain(
      '*1 more request has not changed since the last report.*',
    );
    // R2's stage moved after A's last shown report: 🔄.
    expect(itemText(out, w.r2)).toContain(`${CHANGED_MARK} 🛑`);
    // The question filed in B's first turn: 🆕.
    expect(itemText(out, fresh)).toMatch(
      new RegExp(`^\\d+\\. ${NEW_MARK} `, 'u'),
    );
    // The carried, unchanged P2 under R1 is not shown and is counted, with
    // the other four unchanged questions no printed line names.
    expect(itemText(full.stdout, w.q.p2UnderR1)).not.toBeNull();
    expect(itemText(out, w.q.p2UnderR1)).toBeNull();
    for (const id of [w.q.p1, w.q.p2Named, w.q.p2Other, w.q.p3]) {
      expect(itemText(out, id)).toBeNull();
    }
    expect(block(out)).toContain(
      '*5 more questions have not changed since the last report.*',
    );
    // The open P0 is shown whole.
    expect(whole(out, w.q.p0)).toBe(true);
    expect(itemText(out, w.q.p0)).toBe(itemText(full.stdout, w.q.p0));
  });

  test('a successor whose pickup has not finished: the reason in one line and the D4 fallback, never `first`', async () => {
    const w = await worldA();
    await aPastesReport(w, 3);
    // B says it continues A, but no pickup ran: no picked-up label.
    w.beadB = sessionBead(w, B, 'the next session');
    expect(
      runBr(w.repo, ['update', w.beadB, '--add-label', `continues:${w.beadA}`])
        .ok,
    ).toBe(true);
    const own = await ask(w, B, '3', 'Use zstd instead?', null);
    const path = reportPath(w, 'report.md');
    const out = await status(w, B, at(9), {changes: true, reportFile: path});
    expect(out.code).toBe(0);
    expect(out.stdout).not.toContain(CHANGES_ALL_SHOWN_FIRST);
    expect(block(out.stdout)).toContain(
      `⚠️ Could not tell which report you saw last: the handoff pickup has not finished (${w.beadB} has no picked-up label)`,
    );
    expect(oneLine(out.stdout, own)).toBe(true);
    expect(out.stdout).not.toContain('unchanged');
    // The file has it whole.
    expect(whole(readFileSync(path, 'utf8'), own)).toBe(true);
  });
});

describe('the D4 fallback: no report seen anywhere in the chain', () => {
  async function unseenChain(
    options: {compactQuestions?: boolean} = {},
  ): Promise<World> {
    const w = await worldA(options);
    // A ran a report but its turn never pasted one.
    expect((await status(w, A, at(1))).code).toBe(0);
    await bContinuesA(w);
    return w;
  }

  const REASON =
    'no report you saw from this session or the session it continues could be found';

  test('with --report-file: P0, P1 and message-named questions whole, every other P2 to P4 on one line (a kept request names it or not), one line says so, never "unchanged"', async () => {
    const w = await unseenChain();
    const path = reportPath(w, 'report.md');
    // Claude's message names the P2 "Keep the old disk a week?" (D5).
    const probe = await status(w, B, at(8));
    const named = qid(probe.stdout, w.q.p2Named);
    const message = reportPath(w, 'message.md');
    writeFileSync(message, `- I need ${named} answered.\n`);
    const out = await status(w, B, at(9), {
      changes: true,
      message,
      reportFile: path,
    });
    expect(out.code).toBe(0);
    const text = out.stdout;
    expect(text).not.toContain(CHANGES_ALL_SHOWN_FIRST);
    expect(block(text)).toContain(`⚠️ ${changesFoldedLine(REASON)}`);
    // Whole: the P0, the P1, and the P2 the message names (D5).
    for (const id of [w.q.p0, w.q.p1, w.q.p2Named]) {
      expect(whole(text, id)).toBe(true);
    }
    // One line each, under its full-report number: the P2 filed against the
    // kept request R1 (fix round 1: R1 does not keep it whole here), beside
    // the message-named P2 above, and the P2 and P3 no line names.
    expect(itemText(text, w.r1)).not.toBeNull();
    const file = readFileSync(path, 'utf8');
    for (const id of [w.q.p2UnderR1, w.q.p2Other, w.q.p3]) {
      expect(oneLine(text, id)).toBe(true);
      expect((itemText(text, id) ?? '').split('. ')[0]).toBe(
        (itemText(file, id) ?? '').split('. ')[0],
      );
      expect(whole(file, id)).toBe(true);
    }
    // Every request, nothing counted, nothing called unchanged or answered.
    for (const id of [w.r1, w.r2]) expect(itemText(text, id)).not.toBeNull();
    expect(text).not.toContain('unchanged');
    expect(text).not.toContain('changed since the last report');
    expect(text).not.toContain('Answered or closed');
    expect(text).not.toContain('Ask for the full report');
  });

  test('without --report-file, or with the compact knob off: every item whole, and the reason', async () => {
    const w = await unseenChain();
    const out = await status(w, B, at(9), {changes: true});
    expect(out.code).toBe(0);
    for (const id of Object.values(w.q))
      expect(whole(out.stdout, id)).toBe(true);
    expect(block(out.stdout)).toContain(
      `⚠️ Nothing is marked new or changed, and every question is in full: ${REASON}`,
    );
    expect(out.stdout).not.toContain('unchanged');

    const off = await unseenChain({compactQuestions: false});
    const offOut = await status(off, B, at(9), {
      changes: true,
      reportFile: reportPath(off, 'report.md'),
    });
    expect(offOut.code).toBe(0);
    for (const id of Object.values(off.q)) {
      expect(whole(offOut.stdout, id)).toBe(true);
    }
    expect(offOut.stdout).not.toContain('on one line here');
  });
});

describe('under a chain baseline, a question is called answered only when a read shows it (D3)', () => {
  test('one answered before the pickup, one open but not carried: side by side', async () => {
    const w = await worldA();
    await aPastesReport(w, 3);
    // Answered in A after its last report, so the pickup does not carry it.
    expect(
      runBr(w.repo, ['close', w.q.p3, '--reason', 'answered: gzip it']).ok,
    ).toBe(true);
    const probe = await status(w, A, at(4));
    const p2Id = qid(probe.stdout, w.q.p2Other);
    await bContinuesA(w);
    // Still open, and missing from B's report as if the pickup failed to
    // carry it.
    expect(
      runBr(w.repo, ['update', w.q.p2Other, '--remove-label', `sid:${B}`]).ok,
    ).toBe(true);
    const out = await status(w, B, at(9), {changes: true});
    expect(out.code).toBe(0);
    expect(itemText(out.stdout, w.q.p2Other)).toBeNull();
    const answered =
      /\*Answered or closed since the last report: ([^*]+)\*/u.exec(
        block(out.stdout),
      );
    expect(answered?.[1]).toContain('(Gzip the output?)');
    expect(answered?.[1]).not.toContain(p2Id);
    expect(answered?.[1]).not.toContain('Rename the job?');
    expect(block(out.stdout)).toContain(
      `*No longer in this report, and not known to be answered: ${p2Id} (Rename the job?).*`,
    );
  });
});

// ---------------------------------------------------------------------------
// The walk (reportBaselineFor), with injected readers
// ---------------------------------------------------------------------------

function snap(minute: number, shown: boolean): ReportSnapshot {
  return {
    at: at(minute).toISOString(),
    block: {digest: 'd', lines: 3},
    items: {[`r:m${minute}`]: 'f'},
    message: null,
    shownAt: shown ? at(minute + 1).toISOString() : null,
  };
}

/** Beads by id, and each Claude session's snapshots. */
function walk(input: {
  beads: Record<string, readonly string[]>;
  limit?: number;
  own?: SnapshotsRead;
  snapshots: Record<string, SnapshotsRead>;
  start: null | string;
  /** This session's transcript; absent: one that cannot be opened. */
  transcript?: string;
}) {
  let readersMade = 0;
  const readBead = (id: string): StepRead<StepBead> => {
    const labels = input.beads[id];
    return labels == null
      ? {kind: 'notFound', reason: 'not in the export'}
      : {bead: {id, labels}, kind: 'found'};
  };
  const baseline = reportBaselineFor({
    chain: {
      bead:
        input.start == null
          ? null
          : {id: input.start, labels: input.beads[input.start] ?? []},
      limit: input.limit ?? 50,
      readers: () => {
        readersMade += 1;
        return {readBead};
      },
    },
    env: {},
    readSnapshots: (sessionId) =>
      sessionId === 'own'
        ? (input.own ?? {kind: 'none'})
        : (input.snapshots[sessionId] ?? {kind: 'none'}),
    sessionId: 'own',
    transcript: {
      ok: true,
      path: input.transcript ?? '/nonexistent/transcript.jsonl',
    },
  });
  return {baseline, readersMade};
}

const SUCCESSOR = ['sid:own', 'continues:t-b', 'picked-up'];

describe('reportBaselineFor: the chain step (D1)', () => {
  test('the nearest ancestor with no shown report is skipped and an older one is used', () => {
    const {baseline} = walk({
      beads: {
        't-a': ['sid:sa', 'continued-by:t-b'],
        't-b': ['sid:sb', 'continues:t-a', 'continued-by:t-c'],
        't-c': SUCCESSOR,
      },
      snapshots: {
        sa: {kind: 'found', snapshots: [snap(1, true), snap(5, false)]},
        sb: {kind: 'found', snapshots: [snap(20, false)]},
      },
      start: 't-c',
    });
    expect(baseline).toEqual({
      kind: 'found',
      snapshot: snap(1, true),
      source: {beadId: 't-a', kind: 'chain'},
    });
  });

  test('an ancestor with no snapshot file is skipped too; none shown anywhere is unknown, never first', () => {
    const beads = {
      't-a': ['sid:sa'],
      't-b': ['sid:sb', 'continues:t-a'],
      't-c': SUCCESSOR,
    };
    expect(
      walk({
        beads,
        snapshots: {sa: {kind: 'found', snapshots: [snap(1, true)]}},
        start: 't-c',
      }).baseline,
    ).toMatchObject({kind: 'found', source: {beadId: 't-a', kind: 'chain'}});
    expect(walk({beads, snapshots: {}, start: 't-c'}).baseline).toEqual({
      kind: 'unknown',
      reason:
        'no report you saw from this session or the 2 sessions it continues could be found',
    });
  });

  test('own found wins and own unknown stays, with no chain read', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const transcript = join(sb.path, 'own.jsonl');
    writeFileSync(
      transcript,
      `${JSON.stringify({subtype: 'turn_duration', timestamp: at(10).toISOString(), type: 'system'})}\n`,
    );
    const beads = {
      't-b': ['sid:sb'],
      't-c': SUCCESSOR,
    };
    const snapshots = {
      sb: {kind: 'found', snapshots: [snap(3, true)]},
    } as const;
    const own = walk({
      beads,
      own: {kind: 'found', snapshots: [snap(1, true)]},
      snapshots,
      start: 't-c',
      transcript,
    });
    expect(own.baseline).toEqual({
      kind: 'found',
      snapshot: snap(1, true),
      source: {kind: 'own'},
    });
    expect(own.readersMade).toBe(0);
    // The transcript cannot be opened, so own reads `unknown`: it stays.
    const unknown = walk({
      beads,
      own: {kind: 'found', snapshots: [snap(1, true)]},
      snapshots,
      start: 't-c',
    });
    expect(unknown.baseline.kind).toBe('unknown');
    expect(unknown.readersMade).toBe(0);
    // Control: own `first` (none shown) does read the chain.
    const first = walk({
      beads,
      own: {kind: 'found', snapshots: [snap(1, false)]},
      snapshots,
      start: 't-c',
      transcript,
    });
    expect(first.baseline).toMatchObject({
      kind: 'found',
      source: {beadId: 't-b', kind: 'chain'},
    });
  });

  test('a session that continues nothing stays first and reads nothing more (D2, lazy)', () => {
    const none = walk({
      beads: {'t-c': ['sid:own']},
      snapshots: {},
      start: 't-c',
    });
    expect(none.baseline).toEqual({kind: 'first'});
    expect(none.readersMade).toBe(0);
    const unread = walk({beads: {}, snapshots: {}, start: null});
    expect(unread.baseline).toEqual({kind: 'first'});
    expect(unread.readersMade).toBe(0);
  });

  test('no picked-up label: unknown, before any bead is read', () => {
    const {baseline, readersMade} = walk({
      beads: {'t-c': ['sid:own', 'continues:t-b']},
      snapshots: {},
      start: 't-c',
    });
    expect(baseline.kind).toBe('unknown');
    expect(baseline.kind === 'unknown' && baseline.reason).toStartWith(
      'the handoff pickup has not finished (t-c has no picked-up label)',
    );
    expect(readersMade).toBe(0);
  });

  test('every way the walk can stop before a report is unknown, with its reason', () => {
    const reasonOf = (input: Parameters<typeof walk>[0]): string => {
      const {baseline} = walk(input);
      if (baseline.kind !== 'unknown') throw new Error(baseline.kind);
      return baseline.reason;
    };
    // The predecessor cannot be read.
    expect(
      reasonOf({beads: {'t-c': SUCCESSOR}, snapshots: {}, start: 't-c'}),
    ).toBe(
      'no report you saw from this session could be found, and t-c continues t-b, which could not be read: not in the export',
    );
    // Two predecessors.
    expect(
      reasonOf({
        beads: {'t-c': [...SUCCESSOR, 'continues:t-x']},
        snapshots: {},
        start: 't-c',
      }),
    ).toContain('t-c names 2 predecessors (t-b, t-x)');
    // A loop.
    expect(
      reasonOf({
        beads: {'t-b': ['sid:sb', 'continues:t-c'], 't-c': SUCCESSOR},
        snapshots: {},
        start: 't-c',
      }),
    ).toContain('the chain loops back to t-c');
    // Past the limit.
    expect(
      reasonOf({
        beads: {
          't-a': ['sid:sa'],
          't-b': ['sid:sb', 'continues:t-a'],
          't-c': SUCCESSOR,
        },
        limit: 1,
        snapshots: {},
        start: 't-c',
      }),
    ).toContain('the chain is longer than 1 sessions');
    // An ancestor with no sid: label, and one with two.
    expect(
      reasonOf({
        beads: {'t-b': [], 't-c': SUCCESSOR},
        snapshots: {},
        start: 't-c',
      }),
    ).toBe(
      't-b, a session this one continues, has no sid: label, so which reports are its own is unknown',
    );
    expect(
      reasonOf({
        beads: {'t-b': ['sid:x', 'sid:y'], 't-c': SUCCESSOR},
        snapshots: {},
        start: 't-c',
      }),
    ).toContain('has 2 sid: labels');
    // Its snapshots cannot be read: never "none shown".
    expect(
      reasonOf({
        beads: {'t-b': ['sid:sb'], 't-c': SUCCESSOR},
        snapshots: {sb: {kind: 'unknown', reason: 'EACCES'}},
        start: 't-c',
      }),
    ).toBe(
      'could not read the reports of t-b, a session this one continues: EACCES',
    );
  });
});
