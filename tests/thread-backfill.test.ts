/**
 * `thread backfill` — a thread bead for every session, not just the polite ones
 * (home-base-k0b8n.3, decision K5).
 *
 * Everything here runs against the STATEFUL FAKE bd (tests/fake-bd.ts) and a
 * FAKE `~/.claude/projects` under $TMPDIR. Nothing reads the real home and
 * nothing writes the real threads repo. The transcripts are written by hand
 * rather than copied from a real session, because the facts under test are
 * about TIMESTAMPS and FILE LAYOUT — which record dates the session, which file
 * is a session at all — and a real slice pins neither.
 *
 * NEGATIVE CONTROLS are recorded on home-base-k0b8n.3's notes: each one names
 * the line that was broken, the assertion that went red, and the restore.
 */

import type {BackfillSummary} from '../src/thread/backfill';
import type {BackfillOwnership} from '../src/thread/backfill-ownership';
import type {ThreadFacts} from '../src/thread/facts';

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {dirname, join} from 'path';

import {captureLockPath} from '../src/thread/archive';
import {
  backfillThreads,
  describeBackfill,
  discoverSessionFiles,
  runThreadBackfill,
  scanSessions,
} from '../src/thread/backfill';
import {
  BACKFILL_DESCRIPTION_MARKER,
  backfillOwnership,
  readReportCountEvidence,
  readReportedAtEvidence,
} from '../src/thread/backfill-ownership';
import {bdContext} from '../src/thread/bd';
import {
  backfilledHiddenLine,
  buildBoard,
  renderByRepo,
} from '../src/thread/board';
import {readMessageLog} from '../src/thread/message-log';
import {writeReportToBd} from '../src/thread/report';
import {validateThreadReport} from '../src/thread/schema';
import {startThread} from '../src/thread/start';
import {projectDirSlug} from '../src/thread/transcript-messages';
import {createFakeBd, type FakeBd, type FakeIssue} from './fake-bd';
import {examplePayload} from './thread-schema-example';

const DAY = 86_400_000;
const SESSION = '7f3c1e20-aaaa-4bbb-8ccc-0123456789ab';
const CWD = '/Users/jhaa/Dev/pretend-repo';

interface Harness {
  env: Record<string, string | undefined>;
  fake: FakeBd;
  projects: string;
  root: string;
}

function harness(): Harness {
  const fake = createFakeBd();
  const root = mkdtempSync(join(tmpdir(), 'thread-backfill-'));
  const projects = join(root, 'projects');
  const stateDir = join(root, 'state');
  const xdg = join(root, 'xdg');
  mkdirSync(projects, {recursive: true});
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  // The knobs the thread feature needs; `backfill` itself does not read them,
  // but `thread start` (the adoption tests) does.
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {autoCommit: false, enabled: true, startOnSessionStart: true},
      },
    }),
  );
  return {
    env: {
      ...fake.env,
      JUSTIN_THREADS_REPO_DIR: fake.dir,
      JUSTIN_THREADS_STATE_DIR: stateDir,
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: projects,
      XDG_CONFIG_HOME: xdg,
    },
    fake,
    projects,
    root,
  };
}

interface TranscriptSpec {
  /** Force the file's mtime, to separate it from the records inside. */
  atime?: Date;
  branch?: string;
  cwd?: string;
  /**
   * The `entrypoint` every record carries: `sdk-cli` for a `claude -p` run,
   * `cli` for an interactive or `--bg` one (k0b8n.13). Absent by default, as
   * in every transcript these tests wrote before it.
   */
  entrypoint?: string;
  /** Override the FILENAME's session id (default: sessionId). */
  fileName?: string;
  lines?: string[];
  /** Override the directory the file lands in (default: the cwd's slug). */
  projectDir?: string;
  sessionId?: string;
}

/** One transcript on disk. Returns its path. */
function writeTranscript(
  h: Harness,
  spec: TranscriptSpec & {records: Record<string, unknown>[]},
): string {
  const cwd = spec.cwd ?? CWD;
  const dir = join(h.projects, spec.projectDir ?? projectDirSlug(cwd));
  mkdirSync(dir, {recursive: true});
  const name = spec.fileName ?? `${spec.sessionId ?? SESSION}.jsonl`;
  const path = join(dir, name);
  writeFileSync(
    path,
    `${spec.records.map((record) => JSON.stringify(record)).join('\n')}\n`,
  );
  if (spec.atime != null) utimesSync(path, spec.atime, spec.atime);
  return path;
}

function userRecord(
  text: string,
  at: Date,
  spec: TranscriptSpec = {},
): Record<string, unknown> {
  return {
    cwd: spec.cwd ?? CWD,
    ...(spec.entrypoint == null ? {} : {entrypoint: spec.entrypoint}),
    gitBranch: spec.branch ?? 'main',
    message: {content: text, role: 'user'},
    sessionId: spec.sessionId ?? SESSION,
    timestamp: at.toISOString(),
    type: 'user',
  };
}

function assistantRecord(
  text: string,
  at: Date,
  spec: TranscriptSpec = {},
): Record<string, unknown> {
  return {
    cwd: spec.cwd ?? CWD,
    ...(spec.entrypoint == null ? {} : {entrypoint: spec.entrypoint}),
    gitBranch: spec.branch ?? 'main',
    message: {
      content: [{text, type: 'text'}],
      model: 'claude-opus-5',
      role: 'assistant',
    },
    sessionId: spec.sessionId ?? SESSION,
    timestamp: at.toISOString(),
    type: 'assistant',
  };
}

/** A complete two-message session, `ageDays` old. */
function writeSession(
  h: Harness,
  ageDays: number,
  spec: TranscriptSpec & {
    assistant?: string;
    now?: Date;
    user?: string;
  } = {},
): string {
  const now = spec.now ?? new Date();
  const at = new Date(now.getTime() - ageDays * DAY);
  return writeTranscript(h, {
    ...spec,
    records: [
      userRecord(spec.user ?? 'do the thing please', at, spec),
      assistantRecord(spec.assistant ?? 'I did the thing.', at, spec),
    ],
  });
}

function threads(h: Harness): FakeIssue[] {
  return h.fake.read().issues.filter((issue) => issue.type === 'thread');
}

function metaOf(issue: FakeIssue): Record<string, unknown> {
  return issue.metadata ?? {};
}

/** The facts a REAL report attaches. Nothing here comes from the backfill. */
function reportFacts(now: Date): ThreadFacts {
  return {
    aheadBehind: {ahead: 1, behind: 0},
    autofillFailures: [],
    branch: 'main',
    cwd: CWD,
    dirty: false,
    entrypoint: 'cli',
    firstUserMessage: 'the brief',
    firstUserMessageAt: null,
    headSha: 'deadbee',
    isWorktree: false,
    lastAssistantMessage: 'Done — here is the report.',
    lastAssistantMessageAt: null,
    lastUserMessage: 'go',
    lastUserMessageAt: null,
    model: 'claude-opus-5',
    repo: 'pretend-repo',
    repoPath: CWD,
    reportedAt: now.toISOString(),
    resumeCommand: `cd '${CWD}' && claude --resume ${SESSION}`,
    sessionId: SESSION,
    startedAt: new Date(now.getTime() - DAY).toISOString(),
    tokensAtStop: 42,
    transcriptPath: '/tmp/t.jsonl',
    worktreePath: null,
  };
}

const spies: {mockRestore: () => void}[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function silence(): void {
  spies.push(spyOn(console, 'log').mockImplementation(() => undefined));
  spies.push(spyOn(console, 'error').mockImplementation(() => undefined));
}

function captureStdout(): string[] {
  const lines: string[] = [];
  spies.push(
    spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.join(' '));
    }),
  );
  return lines;
}

function captureStderr(): string[] {
  const lines: string[] = [];
  spies.push(
    spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.join(' '));
    }),
  );
  return lines;
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

describe('discovery: what counts as a session, and when it was last active', () => {
  test('THE DISCRIMINATING ONE: mtime NOW, last record 40 days ago — OUT of a 30-day window', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 40, {atime: now, now});

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.sessionsInWindow).toBe(0);
    expect(summary.created).toBe(0);
    // Read, and then excluded by what was INSIDE it — not skipped unread. If
    // the window were decided by mtime this file would be in, and if the mtime
    // pre-filter were doing the excluding the count below would be 1.
    expect(summary.scan.filesRead).toBe(1);
    expect(summary.scan.skippedOldMtime).toBe(0);
    expect(summary.scan.skippedOutOfWindow).toBe(1);
    expect(threads(h)).toHaveLength(0);
  });

  test('the same transcript one day inside the window IS imported', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 29, {atime: now, now});

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.sessionsInWindow).toBe(1);
    expect(summary.created).toBe(1);
  });

  test('agent-*.jsonl is a SUBAGENT, not a session: counted, never imported', () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    writeTranscript(h, {
      fileName: 'agent-9c1f2a30-bbbb-4ccc-8ddd-0123456789ab.jsonl',
      records: [userRecord('review my plan', now), assistantRecord('ok', now)],
    });

    const discovery = discoverSessionFiles({env: h.env, windowStart: null});

    expect(discovery.skippedAgentFiles).toBe(1);
    expect(discovery.files).toHaveLength(1);
    expect(discovery.files[0]?.fileSessionId).toBe(SESSION);
  });

  test('a subagent transcript under <uuid>/subagents/ is never reached — the scan is one level deep', () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    const nested = join(h.projects, projectDirSlug(CWD), SESSION, 'subagents');
    mkdirSync(nested, {recursive: true});
    writeFileSync(
      join(nested, 'agent-1.jsonl'),
      `${JSON.stringify(userRecord('sub', now))}\n`,
    );

    const discovery = discoverSessionFiles({env: h.env, windowStart: null});

    expect(discovery.files).toHaveLength(1);
    expect(discovery.files[0]?.path.includes('subagents')).toBe(false);
    // Not even counted as an agent file: it was never enumerated at all.
    expect(discovery.skippedAgentFiles).toBe(0);
  });

  test('a justin-loop e2e fixture project directory is skipped BY NAME, and says which', () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    writeTranscript(h, {
      projectDir:
        '-private-var-folders-rz-0lzmwtn54x5-T-justin-loop-e2e-a-6S7JYc-repo',
      records: [userRecord('loop fixture prompt', now)],
      sessionId: '11111111-2222-4333-8444-555555555555',
    });

    const discovery = discoverSessionFiles({env: h.env, windowStart: null});

    expect(discovery.files).toHaveLength(1);
    expect(discovery.skippedFixtureDirs).toHaveLength(1);
    expect(discovery.skippedFixtureDirs[0]).toContain('justin-loop-e2e-a');
    expect(discovery.skippedFixtureDirs[0]).toContain('e2e-justin-loop.ts');
  });

  test('a .jsonl that is not <uuid>.jsonl is counted, not guessed at', () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    writeTranscript(h, {
      fileName: 'notes.jsonl',
      records: [userRecord('not a session', now)],
    });

    const discovery = discoverSessionFiles({env: h.env, windowStart: null});

    expect(discovery.files).toHaveLength(1);
    expect(discovery.skippedNonSessionFiles).toBe(1);
  });

  test('an UPPERCASE uuid is still a session (63 of them exist on this machine)', () => {
    const h = harness();
    const now = new Date();
    writeTranscript(h, {
      fileName: '74A3F4F7-26B3-40F5-9616-6FDC4EF62A67.jsonl',
      records: [userRecord('hello', now)],
    });

    const discovery = discoverSessionFiles({env: h.env, windowStart: null});

    expect(discovery.skippedNonSessionFiles).toBe(0);
    expect(discovery.files).toHaveLength(1);
  });

  test('an unreadable transcripts root is a FAILURE, never "no sessions"', async () => {
    const h = harness();
    const summary = await backfillThreads({
      days: 30,
      env: {...h.env, JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(h.root, 'gone')},
    });

    expect(summary.sessionsInWindow).toBe(0);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]).toContain('readdir');
    expect(summary.failures[0]).toContain('the scan saw NOTHING');
  });

  test('the mtime pre-filter never opens a months-old file, and says how many it skipped', () => {
    const h = harness();
    const now = new Date();
    const old = new Date(now.getTime() - 200 * DAY);
    writeSession(h, 200, {atime: old, now});
    writeSession(h, 1, {
      now,
      sessionId: '22222222-3333-4444-8555-666666666666',
    });

    const discovery = discoverSessionFiles({
      env: h.env,
      windowStart: new Date(now.getTime() - 30 * DAY),
    });

    expect(discovery.skippedOldMtime).toBe(1);
    expect(discovery.files).toHaveLength(1);
  });

  test('a transcript with no timestamp anywhere is a NAMED SKIP, never a run failure (F1)', () => {
    const h = harness();
    const path = writeTranscript(h, {
      records: [{message: {content: 'hi', role: 'user'}, type: 'user'}],
    });

    const discovery = discoverSessionFiles({env: h.env, windowStart: null});
    const scan = scanSessions(discovery.files, new Date(0));

    expect(scan.sessions).toHaveLength(0);
    expect(scan.skippedUndated).toBe(1);
    // NAMED: the count alone would leave three permanently-undated files on this
    // machine unidentifiable. NOT a failure: it does not mean the run failed.
    expect(scan.undatedFiles).toEqual([path]);
    expect(scan.failures).toEqual([]);
  });

  test('THE F1 ACCEPTANCE: an undated transcript EXITS 0 and names itself under a note', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    const undated = writeTranscript(h, {
      records: [{message: {content: 'hi', role: 'user'}, type: 'user'}],
      sessionId: '33333333-4444-4555-8666-777777777777',
    });
    const out = captureStdout();
    const err = captureStderr();

    const code = await runThreadBackfill({
      autoCommit: false,
      days: 30,
      env: h.env,
      now,
    });

    // The whole point: the daily chore is GREEN on a machine that has one of
    // these for ever, while the file is still named on every run.
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('1 created');
    const stderr = err.join('\n');
    expect(stderr).toContain('note: 1 transcript carries no timestamp');
    expect(stderr).toContain(undated);
    // A note, not a warning: nothing about the run went wrong.
    expect(stderr).not.toContain('⚠️');
  });

  test('the NEGATIVE CONTROL for F1: a projects root that cannot be read still EXITS 1', async () => {
    const h = harness();
    const err = captureStderr();
    captureStdout();

    const code = await runThreadBackfill({
      autoCommit: false,
      days: 30,
      env: {...h.env, JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(h.root, 'gone')},
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('⚠️');
  });

  test('--json carries the undated paths, so the skip is not text-only', async () => {
    const h = harness();
    const now = new Date();
    const undated = writeTranscript(h, {
      records: [{message: {content: 'hi', role: 'user'}, type: 'user'}],
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.scan.skippedUndated).toBe(1);
    expect(summary.scan.undatedFiles).toEqual([undated]);
    expect(summary.failures).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

describe('creating a backfill bead (K5)', () => {
  test('an OPEN bead, titled from the first user message, noted with the last Claude response', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 2, {
      assistant: 'Here is the status report you asked for.',
      now,
      user: 'first line of the brief\nsecond line nobody titles with',
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.created).toBe(1);
    const bead = threads(h)[0];
    if (bead == null) throw new Error('no bead was created');
    // OPEN, not in_progress: this session is not running, it ended.
    expect(bead.status).toBe('open');
    expect(bead.title).toBe('first line of the brief');
    expect(bead.notes).toContain('Here is the status report you asked for.');
    expect(bead.description).toContain('BACKFILLED FROM THE TRANSCRIPT');
    expect(bead.description).toContain('claude --resume');
    const meta = metaOf(bead);
    expect(meta.source).toBe('backfill');
    expect(meta.sessionId).toBe(SESSION);
    expect(meta.reportCount).toBe(0);
    expect(meta.reportedAt).toBeNull();
    expect(meta.firstUserMessage).toContain('first line of the brief');
    expect(meta.lastAssistantMessage).toBe(
      'Here is the status report you asked for.',
    );
    expect(meta.lastActivityAt).toBe(
      new Date(now.getTime() - 2 * DAY).toISOString(),
    );
    expect(String(meta.resumeCommand)).toContain(`claude --resume ${SESSION}`);
  });

  test('a title longer than 100 characters is cut, and says it was', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now, user: 'x'.repeat(400)});

    await backfillThreads({days: 30, env: h.env, now});

    const title = threads(h)[0]?.title ?? '';
    expect(title).toHaveLength(100);
    expect(title.endsWith('…')).toBe(true);
  });

  test('a session with nothing Justin said is COUNTED and never imported', async () => {
    const h = harness();
    const now = new Date();
    writeTranscript(h, {
      records: [
        // A hook-only session: an injected reminder and Claude's reply.
        {
          cwd: CWD,
          message: {
            content: '<system-reminder>be good</system-reminder>',
            role: 'user',
          },
          sessionId: SESSION,
          timestamp: now.toISOString(),
          type: 'user',
        },
        assistantRecord('ok', now),
      ],
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.created).toBe(0);
    expect(summary.sessionsInWindow).toBe(0);
    expect(summary.scan.skippedNoUserMessage).toBe(1);
    expect(threads(h)).toHaveLength(0);
    expect(describeBackfill(summary)).toContain('1 skipped (no user message)');
  });

  test('the SECOND run creates nothing and writes nothing (idempotency)', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});

    const first = await backfillThreads({days: 30, env: h.env, now});
    expect(first.created).toBe(1);

    const logBefore = h.fake.read().log.length;
    const second = await backfillThreads({days: 30, env: h.env, now});

    expect(second.created).toBe(0);
    expect(second.refreshed).toBe(0);
    expect(second.unchanged).toBe(1);
    expect(threads(h)).toHaveLength(1);
    // Exactly ONE bd command on the second run: the single up-front list.
    expect(h.fake.read().log.length - logBefore).toBe(1);
  });

  test('--dry-run counts what it WOULD do and writes nothing at all', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});

    const summary = await backfillThreads({
      days: 30,
      dryRun: true,
      env: h.env,
      now,
    });

    expect(summary.created).toBe(1);
    expect(summary.dryRun).toBe(true);
    expect(threads(h)).toHaveLength(0);
    expect(describeBackfill(summary)).toContain('DRY RUN, nothing was written');

    // K11 (k0b8n.10): a header at column 2, then each fact at the body column
    // with a blank line between — it used to be one 250-character line.
    const lines = describeBackfill(summary).split('\n');
    expect(lines[0]).toBe('  📼 backfill — DRY RUN, nothing was written');
    expect(lines.filter((_line, index) => index % 2 === 1)).toEqual([
      '',
      '',
      '',
    ]);
    const facts = lines.filter((_line, index) => index > 0 && index % 2 === 0);
    expect(facts).toHaveLength(3);
    for (const fact of facts) expect(fact).toMatch(/^ {6}\S/u);
    expect(facts[2]).toStartWith('      message logs: ');
    expect(describeBackfill(summary)).not.toContain('\u001b');
    expect(describeBackfill(summary, {color: true, width: null})).toContain(
      '\u001b[33mDRY RUN, nothing was written\u001b[0m',
    );
  });

  test('--json still COMMITS, and its stdout is still only the JSON (D13)', async () => {
    // The exemption this replaces left beads written and uncommitted whenever
    // anything ran with --json — including the chores job, if it ever grows a
    // --json. The commit line goes to STDERR, so it was never able to corrupt
    // the document it was held back to protect.
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    const out = captureStdout();
    const err = captureStderr();

    await runThreadBackfill({
      autoCommit: true,
      days: 30,
      env: h.env,
      json: true,
      now,
    });

    // The fake threads repo is a real directory but NOT a git repo, so the
    // commit FAILS — which is the observable proof that it was attempted.
    expect(err.join('\n')).toContain('could NOT be committed');
    expect(out).toHaveLength(1);
    const parsed: unknown = JSON.parse(out[0] ?? '');
    expect((parsed as {created: number}).created).toBe(1);
  });

  test('a bd read failure is NOT RECORDED loud, and nothing is written (D5)', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});

    const summary = await backfillThreads({
      days: 30,
      env: {...h.env, JUSTIN_THREADS_REPO_DIR: join(h.root, 'not-a-workspace')},
      now,
    });

    expect(summary.created).toBe(0);
    // The sessions were still MEASURED — the failure is about bd, and saying
    // "0 sessions" here would blame the transcripts.
    expect(summary.sessionsInWindow).toBe(1);
    expect(summary.failures.join('\n')).toContain('NOT RECORDED');
  });
});

// ---------------------------------------------------------------------------
// Refreshing
// ---------------------------------------------------------------------------

describe('refreshing an existing thread (K5)', () => {
  test('a backfill bead is rewritten when the transcript ADVANCES, and not before', async () => {
    const h = harness();
    const now = new Date();
    const path = writeSession(h, 3, {now, user: 'the original brief'});

    await backfillThreads({days: 30, env: h.env, now});
    const firstNotes = threads(h)[0]?.notes ?? '';

    // Nothing new: no write.
    const quiet = await backfillThreads({days: 30, env: h.env, now});
    expect(quiet.refreshed).toBe(0);
    expect(quiet.unchanged).toBe(1);

    // The session was resumed and said more.
    writeFileSync(
      path,
      [
        JSON.stringify(
          userRecord('the original brief', new Date(now.getTime() - 3 * DAY)),
        ),
        JSON.stringify(
          assistantRecord(
            'I did the thing.',
            new Date(now.getTime() - 3 * DAY),
          ),
        ),
        JSON.stringify(userRecord('one more thing', now)),
        JSON.stringify(assistantRecord('done, here is the report', now)),
        '',
      ].join('\n'),
    );

    const advanced = await backfillThreads({days: 30, env: h.env, now});

    expect(advanced.refreshed).toBe(1);
    expect(advanced.refreshedBackfill).toBe(1);
    expect(threads(h)).toHaveLength(1);
    const bead = threads(h)[0];
    if (bead == null) throw new Error('the bead vanished');
    expect(bead.notes).not.toBe(firstNotes);
    expect(bead.notes).toContain('done, here is the report');
    expect(metaOf(bead).lastUserMessage).toBe('one more thing');
    expect(metaOf(bead).lastActivityAt).toBe(now.toISOString());
    // Still OPEN: a refresh must never claim the session came back to life.
    expect(bead.status).toBe('open');
    // And still titled by the FIRST message, which did not change.
    expect(bead.title).toBe('the original brief');
  });

  test('a STARTED-but-never-reported thread gets its messages and NOTHING else', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now, user: 'what the session was for'});
    // A bead as `thread start` wrote it BEFORE k0b8n.1 existed: no messages.
    h.fake.write({
      ...h.fake.read(),
      issues: [
        {
          description: 'NO REPORT YET — started but never reported.',
          id: 'jl-t9',
          metadata: {
            reportCount: 0,
            reportedAt: null,
            sessionId: SESSION,
            source: 'start',
            threadStartedAt: new Date(now.getTime() - DAY).toISOString(),
          },
          notes: 'NO REPORT YET.',
          parent: null,
          status: 'in_progress',
          title: '(untitled) pretend-repo session 7f3c1e20',
          type: 'thread',
        },
      ],
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.created).toBe(0);
    expect(summary.refreshed).toBe(1);
    expect(summary.refreshedMessages).toBe(1);
    const bead = threads(h)[0];
    if (bead == null) throw new Error('the bead vanished');
    // THE BODY IS THE REPORT PATH'S. Untouched, all four of them.
    expect(bead.title).toBe('(untitled) pretend-repo session 7f3c1e20');
    expect(bead.description).toBe(
      'NO REPORT YET — started but never reported.',
    );
    expect(bead.notes).toBe('NO REPORT YET.');
    expect(bead.status).toBe('in_progress');
    // The messages, and the stamp that says who filled them in.
    expect(metaOf(bead).firstUserMessage).toBe('what the session was for');
    expect(metaOf(bead).lastAssistantMessage).toBe('I did the thing.');
    expect(metaOf(bead).messagesSource).toBe('backfill');
    expect(metaOf(bead).source).toBe('start');
  });

  test('a PRE-K4 reported thread — SOME messages, not all — is refreshed even with no new activity', async () => {
    // The real case k0b8n.1 found on th-lve: every bead written before
    // 2026-09-19 carries a `lastUserMessage` (cut at 1500 chars, with raw
    // pasted_content tags) and NO `firstUserMessage` at all. Nothing about that
    // session will ever advance again, so "the transcript moved on" cannot be
    // the trigger — "any one of the K4 fields is missing" has to be, and the
    // rewrite replaces ALL of them together rather than the missing one.
    const h = harness();
    const now = new Date();
    const at = new Date(now.getTime() - DAY);
    writeSession(h, 1, {
      assistant: 'the real last response',
      now,
      user: 'the real first message',
    });
    h.fake.write({
      ...h.fake.read(),
      issues: [
        {
          description: 'the report',
          id: 'jl-t9',
          metadata: {
            lastUserMessage: 'a 1500-char truncat',
            lastUserMessageAt: at.toISOString(),
            // reportedAt EQUALS the transcript's last record, so `advanced` is
            // false and only the missing-field trigger can fire.
            reportedAt: at.toISOString(),
            sessionId: SESSION,
            source: 'report',
          },
          notes: 'the rendered report',
          parent: null,
          status: 'in_progress',
          title: 'a real report',
          type: 'thread',
        },
      ],
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.refreshed).toBe(1);
    expect(summary.refreshedMessages).toBe(1);
    const bead = threads(h)[0];
    if (bead == null) throw new Error('the bead vanished');
    expect(metaOf(bead).firstUserMessage).toBe('the real first message');
    // The truncated one is REPLACED, not left beside the new fields.
    expect(metaOf(bead).lastUserMessage).toBe('the real first message');
    expect(metaOf(bead).lastAssistantMessage).toBe('the real last response');
    expect(metaOf(bead).messagesSource).toBe('backfill');
    // The body still belongs to the report path.
    expect(bead.title).toBe('a real report');
    expect(bead.notes).toBe('the rendered report');
  });

  test('a reported thread that already has its messages, with no new activity, is UNTOUCHED', async () => {
    const h = harness();
    const now = new Date();
    const at = new Date(now.getTime() - DAY);
    writeSession(h, 1, {now});
    h.fake.write({
      ...h.fake.read(),
      issues: [
        {
          description: 'the report',
          id: 'jl-t9',
          metadata: {
            firstUserMessage: 'do the thing please',
            firstUserMessageAt: at.toISOString(),
            lastAssistantMessage: 'I did the thing.',
            lastAssistantMessageAt: at.toISOString(),
            lastUserMessage: 'do the thing please',
            lastUserMessageAt: at.toISOString(),
            reportedAt: now.toISOString(),
            resumeCommand: `cd '${CWD}' && claude --resume ${SESSION}`,
            sessionId: SESSION,
            source: 'report',
          },
          notes: 'the rendered report',
          parent: null,
          status: 'in_progress',
          title: 'a real report',
          type: 'thread',
        },
      ],
    });
    const logBefore = h.fake.read().log.length;

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.refreshed).toBe(0);
    expect(summary.unchanged).toBe(1);
    expect(h.fake.read().log.length - logBefore).toBe(1); // the list, nothing else
    const bead = threads(h)[0];
    if (bead == null) throw new Error('the bead vanished');
    expect(metaOf(bead).messagesSource).toBeUndefined();
  });

  test('a field that is null because the TRANSCRIPT has none is not rewritten every run', async () => {
    // The loop this guards: "any K4 field is null" stays true forever for a
    // session Claude never answered, and that session's transcript will never
    // advance again — so the trigger fires on every tick. Without the
    // patch-equality check the hourly job would rewrite the same bytes onto the
    // same bead 24 times a day, for ever.
    const h = harness();
    const now = new Date();
    const at = new Date(now.getTime() - DAY);
    writeTranscript(h, {
      records: [userRecord('a question nobody answered', at)],
    });
    h.fake.write({
      ...h.fake.read(),
      issues: [
        {
          description: 'NO REPORT YET',
          id: 'jl-t9',
          metadata: {sessionId: SESSION, source: 'start'},
          notes: 'NO REPORT YET.',
          parent: null,
          status: 'in_progress',
          title: '(untitled) session',
          type: 'thread',
        },
      ],
    });

    const first = await backfillThreads({days: 30, env: h.env, now});
    expect(first.refreshed).toBe(1);
    const bead = threads(h)[0];
    if (bead == null) throw new Error('the bead vanished');
    // Still null, and honestly so — the transcript has no assistant text.
    expect(metaOf(bead).lastAssistantMessage).toBeNull();

    const logBefore = h.fake.read().log.length;
    const second = await backfillThreads({days: 30, env: h.env, now});

    expect(second.refreshed).toBe(0);
    expect(second.unchanged).toBe(1);
    expect(h.fake.read().log.length - logBefore).toBe(1); // the list, nothing else
  });

  test('a CLOSED thread is never touched, and never duplicated', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    h.fake.write({
      ...h.fake.read(),
      issues: [
        {
          closeReason: 'Justin closed it',
          description: 'done',
          id: 'jl-t9',
          metadata: {sessionId: SESSION, source: 'report'},
          notes: 'the report',
          parent: null,
          status: 'closed',
          title: 'a finished thread',
          type: 'thread',
        },
      ],
    });
    const logBefore = h.fake.read().log.length;

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.created).toBe(0);
    expect(summary.refreshed).toBe(0);
    expect(summary.unchanged).toBe(1);
    expect(threads(h)).toHaveLength(1);
    expect(threads(h)[0]?.status).toBe('closed');
    expect(threads(h)[0]?.notes).toBe('the report');
    expect(h.fake.read().log.length - logBefore).toBe(1);
  });

  test('two beads for one session is a FAILURE (D1), and nothing is written for it', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    const duplicate = (id: string): FakeIssue => ({
      description: '',
      id,
      metadata: {sessionId: SESSION, source: 'backfill'},
      notes: '',
      parent: null,
      status: 'open',
      title: id,
      type: 'thread',
    });
    h.fake.write({
      ...h.fake.read(),
      issues: [duplicate('jl-t1'), duplicate('jl-t2')],
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.created).toBe(0);
    expect(summary.refreshed).toBe(0);
    expect(summary.failures.join('\n')).toContain('D1 says one');
    expect(threads(h)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Adoption — one bead per session, whoever gets there first (D1)
// ---------------------------------------------------------------------------

describe('adoption: a backfilled session that later runs keeps ONE bead', () => {
  test('thread start ADOPTS the backfill bead in place', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now, user: 'the brief that titled it'});
    await backfillThreads({days: 30, env: h.env, now});
    const backfilled = threads(h)[0];
    if (backfilled == null) throw new Error('nothing was backfilled');

    const outcome = await startThread({
      autoCommit: false,
      cwd: h.root,
      env: h.env,
      sessionId: SESSION,
    });

    expect(outcome.kind).toBe('created');
    expect(threads(h)).toHaveLength(1);
    const bead = threads(h)[0];
    if (bead == null) throw new Error('the bead vanished');
    expect(bead.id).toBe(backfilled.id);
    // No longer a backfill row: the session is RUNNING and belongs on the board.
    expect(bead.status).toBe('in_progress');
    expect(metaOf(bead).source).toBe('start');
    expect(bead.description).toContain('NO REPORT YET');
    // The good title survives the adoption.
    expect(bead.title).toBe('the brief that titled it');
  });

  test('thread start leaves a CLOSED backfill bead closed', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    await backfillThreads({days: 30, env: h.env, now});
    const state = h.fake.read();
    const bead = state.issues.find((issue) => issue.type === 'thread');
    if (bead == null) throw new Error('nothing was backfilled');
    bead.status = 'closed';
    h.fake.write(state);

    const outcome = await startThread({
      autoCommit: false,
      cwd: h.root,
      env: h.env,
      sessionId: SESSION,
    });

    expect(outcome.kind).toBe('existing');
    expect(threads(h)).toHaveLength(1);
    expect(threads(h)[0]?.status).toBe('closed');
  });

  test('thread report REWRITES the backfill bead: one bead, source report, in_progress', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now, user: 'the brief'});
    await backfillThreads({days: 30, env: h.env, now});
    const backfilled = threads(h)[0];
    if (backfilled == null) throw new Error('nothing was backfilled');
    silence();

    const raw = examplePayload();
    raw.asks = [];
    raw.priorAsks = [];
    raw.title = 'the session finally reported';
    const validated = validateThreadReport(raw);
    if (validated.status !== 'ok')
      throw new Error('the example payload stopped validating');
    const ctx = bdContext(h.env);
    ctx.repoDir = h.fake.dir;
    const result = await writeReportToBd({
      ctx,
      facts: reportFacts(now),
      payload: validated.payload,
      sessionId: SESSION,
    });

    expect(result.status).toBe('written');
    if (result.status !== 'written') throw new Error('unreachable');
    expect(result.threadId).toBe(backfilled.id);
    expect(threads(h)).toHaveLength(1);
    const bead = threads(h)[0];
    if (bead == null) throw new Error('the bead vanished');
    expect(bead.id).toBe(backfilled.id);
    expect(bead.status).toBe('in_progress');
    expect(metaOf(bead).source).toBe('report');
    expect(metaOf(bead).messagesSource).toBe('report');
  });
});

// ---------------------------------------------------------------------------
// Ownership is proven, not declared (home-base-k0b8n.19)
// ---------------------------------------------------------------------------

/**
 * The shape th-fs3, th-ttp and th-mq0 had at threads 1b912a6~1, just before the
 * backfill run that erased them (read from the threads repo, 2026-09-25):
 * created by backfill, then reported onto by an SDK older than 7e637d8, which
 * never flipped `source`. So the label says backfill while `reportCount`,
 * `reportedAt`, the description and the notes are all the REPORT's.
 */
function reportedUnderBackfillLabel(
  now: Date,
  metadata: Record<string, unknown> = {},
): FakeIssue {
  const reportedAt = new Date(now.getTime() - 2 * DAY).toISOString();
  return {
    description: 'GOAL: Finish epic health-logger-rn-g8p (SQLite local cache)',
    id: 'jl-t9',
    metadata: {
      cwd: '/Users/jhaa/Dev/health-logger-rn',
      lastActivityAt: reportedAt,
      messagesSource: 'backfill',
      reportCount: 1,
      reportedAt,
      sessionId: SESSION,
      source: 'backfill',
      ...metadata,
    },
    notes: 'THE RENDERED STATUS REPORT — 13,457 characters in the real th-fs3',
    parent: null,
    status: 'in_progress',
    title: 'health-logger-rn g8p finish conductor',
    type: 'thread',
  };
}

/**
 * A bead that passes every D-A check EXCEPT what `metadata` overrides: the
 * backfill label, reportCount 0, reportedAt null, and a description that
 * starts with the marker. The notes are a human's, so a rewrite is visible.
 */
function backfillBodied(
  now: Date,
  metadata: Record<string, unknown>,
  description = `${BACKFILL_DESCRIPTION_MARKER} — this session never reported.`,
): FakeIssue {
  return {
    description,
    id: 'jl-t9',
    metadata: {
      lastActivityAt: new Date(now.getTime() - 2 * DAY).toISOString(),
      reportCount: 0,
      reportedAt: null,
      sessionId: SESSION,
      source: 'backfill',
      ...metadata,
    },
    notes: 'notes a human wrote, which no backfill may replace',
    parent: null,
    status: 'open',
    title: 'a title a human chose',
    type: 'thread',
  };
}

function seed(h: Harness, issue: FakeIssue): void {
  h.fake.write({...h.fake.read(), issues: [issue]});
}

function onlyThread(h: Harness): FakeIssue {
  const all = threads(h);
  if (all.length !== 1) {
    throw new Error(`expected exactly one thread bead, found ${all.length}`);
  }
  const [bead] = all;
  if (bead == null) throw new Error('unreachable');
  return bead;
}

/** Write a REAL report onto the session's bead, through `writeReportToBd`. */
async function reportOnto(h: Harness, now: Date): Promise<void> {
  const raw = examplePayload();
  raw.asks = [];
  raw.priorAsks = [];
  raw.title = 'the session finally reported';
  const validated = validateThreadReport(raw);
  if (validated.status !== 'ok') {
    throw new Error('the example payload stopped validating');
  }
  const ctx = bdContext(h.env);
  ctx.repoDir = h.fake.dir;
  const result = await writeReportToBd({
    ctx,
    facts: reportFacts(now),
    payload: validated.payload,
    sessionId: SESSION,
  });
  if (result.status !== 'written') {
    throw new Error(`the report was not written: ${result.status}`);
  }
}

/** Resume the session in its transcript: two more records, at `at`. */
function advanceTranscript(path: string, first: Date, at: Date): void {
  writeFileSync(
    path,
    [
      JSON.stringify(userRecord('the brief', first)),
      JSON.stringify(assistantRecord('I did the thing.', first)),
      JSON.stringify(userRecord('one more thing', at)),
      JSON.stringify(assistantRecord('the newest answer', at)),
      '',
    ].join('\n'),
  );
}

describe('k0b8n.19: backfill rewrites a body only when it can PROVE it wrote it', () => {
  test('D-C: thread report onto a backfill bead writes source report and messagesSource report, through the merge', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now, user: 'the brief'});
    await backfillThreads({days: 30, env: h.env, now});
    const backfilled = onlyThread(h);
    expect(metaOf(backfilled)).toMatchObject({
      messagesSource: 'backfill',
      reportCount: 0,
      reportedAt: null,
      source: 'backfill',
    });
    const backfillActivity = metaOf(backfilled).lastActivityAt;
    silence();

    await reportOnto(h, now);

    const bead = onlyThread(h);
    // The fixture MERGES, as bd 1.1.0 does (metadata.ts): a key the report does
    // not send survives. Without this the two assertions below could pass on
    // a fixture that replaces, and would prove nothing about an omitted key.
    expect(metaOf(bead).lastActivityAt).toBe(backfillActivity);
    expect(metaOf(bead).source).toBe('report');
    expect(metaOf(bead).messagesSource).toBe('report');
    expect(metaOf(bead).reportCount).toBe(1);
    expect(backfillOwnership(bead).kind).toBe('notBackfill');
  });

  test('AC 1: a backfill-created thread that REPORTED keeps its report when the transcript advances', async () => {
    const h = harness();
    const now = new Date();
    const first = new Date(now.getTime() - DAY);
    const path = writeSession(h, 1, {now, user: 'the brief'});
    await backfillThreads({days: 30, env: h.env, now});
    silence();
    await reportOnto(h, now);
    const reported = onlyThread(h);
    expect(reported.description).not.toContain(BACKFILL_DESCRIPTION_MARKER);

    // The session is resumed AFTER its report and says more.
    const later = new Date(now.getTime() + 60 * 60 * 1000);
    advanceTranscript(path, first, later);
    const summary = await backfillThreads({
      days: 30,
      env: h.env,
      now: new Date(later.getTime() + 60 * 1000),
    });

    expect(summary.refreshedBackfill).toBe(0);
    const bead = onlyThread(h);
    expect(bead.title).toBe(reported.title);
    expect(bead.description).toBe(reported.description ?? '');
    expect(bead.notes).toBe(reported.notes ?? '');
    expect(metaOf(bead).reportCount).toBe(1);
    expect(metaOf(bead).reportedAt).toBe(metaOf(reported).reportedAt);
    expect(metaOf(bead).source).toBe('report');
    // What backfill IS allowed to do to a reported thread still happened.
    expect(metaOf(bead).lastUserMessage).toBe('one more thing');
  });

  test('AC 2, THE NEGATIVE CONTROL: the erased shape keeps its body and is relabelled source report (D-B)', async () => {
    const h = harness();
    const now = new Date();
    // Last record a day ago; the report was two days ago — so the transcript
    // HAS advanced, which is the condition that fired the erasure.
    writeSession(h, 1, {now, user: 'the brief'});
    const before = reportedUnderBackfillLabel(now);
    seed(h, before);

    const summary = await backfillThreads({days: 30, env: h.env, now});

    const bead = onlyThread(h);
    // THE BODY IS THE REPORT'S. These four are what 1b912a6 destroyed.
    expect(bead.title).toBe(before.title);
    expect(bead.description).toBe(before.description ?? '');
    expect(bead.notes).toBe(before.notes ?? '');
    expect(metaOf(bead).reportCount).toBe(1);
    expect(metaOf(bead).reportedAt).toBe(metaOf(before).reportedAt);
    // The refresh also rewrote cwd from the transcript; it must not.
    expect(metaOf(bead).cwd).toBe('/Users/jhaa/Dev/health-logger-rn');
    expect(bead.status).toBe('in_progress');
    // D-B: the label is repaired, so the board stops hiding a reported thread.
    expect(metaOf(bead).source).toBe('report');
    expect(summary.refreshedBackfill).toBe(0);
    expect(summary.relabelled).toHaveLength(1);
    expect(summary.relabelled[0]).toContain('jl-t9 relabelled');
    expect(summary.relabelled[0]).toContain('reportCount 1');
    expect(summary.notOwned).toEqual([]);
    expect(summary.failures).toEqual([]);
  });

  test('D-B relabels even when nothing else is due, and prints one line naming the thread and why', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 3, {now, user: 'the brief'});
    const at = new Date(now.getTime() - 3 * DAY).toISOString();
    // Every message present and the transcript NOT advanced: before D-B this
    // thread would be `unchanged` for ever, and hidden from the board for ever.
    seed(
      h,
      reportedUnderBackfillLabel(now, {
        firstUserMessage: 'the brief',
        firstUserMessageAt: at,
        lastActivityAt: now.toISOString(),
        lastAssistantMessage: 'I did the thing.',
        lastAssistantMessageAt: at,
        lastUserMessage: 'the brief',
        lastUserMessageAt: at,
        reportedAt: now.toISOString(),
        resumeCommand: `cd '${CWD}' && claude --resume ${SESSION}`,
      }),
    );
    captureStdout();
    const err = captureStderr();

    const code = await runThreadBackfill({
      autoCommit: false,
      days: 30,
      env: h.env,
      now,
    });

    expect(code).toBe(0);
    const bead = onlyThread(h);
    expect(metaOf(bead).source).toBe('report');
    // ONLY the label was written: the messages were already right.
    expect(metaOf(bead).messagesSource).toBe('backfill');
    expect(bead.notes).toContain('THE RENDERED STATUS REPORT');
    const noteLines = err
      .join('\n')
      .split('\n')
      .filter((line) => {
        return line.includes('note: jl-t9');
      });
    expect(noteLines).toHaveLength(1);
    expect(noteLines[0]).toContain(
      'note: jl-t9 relabelled source=backfill → report',
    );
    expect(err.join('\n')).toContain('it carries a real report (reportCount 1');
  });

  test('a second run after the relabel writes nothing and prints nothing about it', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    seed(h, reportedUnderBackfillLabel(now));
    await backfillThreads({days: 30, env: h.env, now});

    const logBefore = h.fake.read().log.length;
    const second = await backfillThreads({days: 30, env: h.env, now});

    expect(second.relabelled).toEqual([]);
    expect(second.notOwned).toEqual([]);
    expect(second.refreshed).toBe(0);
    expect(h.fake.read().log.length - logBefore).toBe(1); // the list, nothing else
  });

  test.each([
    ['a string', '1'],
    ['null', null],
    ['a negative number', -1],
    ['a fraction', 1.5],
  ])(
    'AC 2: a MALFORMED reportCount (%s) is not-ours — body and label left alone, and named',
    async (_label, reportCount) => {
      const h = harness();
      const now = new Date();
      writeSession(h, 1, {now, user: 'the brief'});
      const before = backfillBodied(now, {reportCount});
      seed(h, before);

      const summary = await backfillThreads({days: 30, env: h.env, now});

      const bead = onlyThread(h);
      expect(bead.title).toBe(before.title);
      expect(bead.description).toBe(before.description ?? '');
      expect(bead.notes).toBe(before.notes ?? '');
      expect(metaOf(bead).reportCount).toEqual(reportCount);
      // UNKNOWN is not evidence of a report: the label stays.
      expect(metaOf(bead).source).toBe('backfill');
      expect(summary.refreshedBackfill).toBe(0);
      expect(summary.relabelled).toEqual([]);
      expect(summary.notOwned).toHaveLength(1);
      expect(summary.notOwned[0]).toContain('jl-t9');
      expect(summary.notOwned[0]).toContain('is not a report count');
      // A named skip, not a run failure.
      expect(summary.failures).toEqual([]);
    },
  );

  test('a backfill-labelled bead whose description lost the marker is not-ours', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    const before = backfillBodied(now, {}, 'a description a human rewrote');
    seed(h, before);

    const summary = await backfillThreads({days: 30, env: h.env, now});

    const bead = onlyThread(h);
    expect(bead.description).toBe('a description a human rewrote');
    expect(bead.notes).toBe(before.notes ?? '');
    expect(summary.refreshedBackfill).toBe(0);
    expect(summary.notOwned[0]).toContain('does not start with');
  });

  test('the positive control: a bead that passes every check IS still refreshed', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {assistant: 'the newest answer', now});
    seed(h, backfillBodied(now, {}));

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.refreshedBackfill).toBe(1);
    expect(summary.notOwned).toEqual([]);
    const bead = onlyThread(h);
    expect(bead.notes).toContain('the newest answer');
    expect(bead.description).toStartWith(BACKFILL_DESCRIPTION_MARKER);
  });
});

describe('k0b8n.19 D-D: thread start adopts only a bead backfill provably owns', () => {
  test('the erased shape is NOT adopted: its report survives a resume', async () => {
    const h = harness();
    const now = new Date();
    const before = reportedUnderBackfillLabel(now);
    seed(h, before);

    const outcome = await startThread({
      autoCommit: false,
      cwd: h.root,
      env: h.env,
      sessionId: SESSION,
    });

    expect(outcome.kind).toBe('existing');
    const bead = onlyThread(h);
    expect(bead.description).toBe(before.description ?? '');
    expect(bead.notes).toBe(before.notes ?? '');
    expect(bead.title).toBe(before.title);
    expect(metaOf(bead)).toEqual(before.metadata ?? {});
  });

  test('a backfill-labelled bead with a malformed reportCount is NOT adopted', async () => {
    const h = harness();
    const now = new Date();
    const before = backfillBodied(now, {reportCount: 'three'});
    seed(h, before);

    const outcome = await startThread({
      autoCommit: false,
      cwd: h.root,
      env: h.env,
      sessionId: SESSION,
    });

    expect(outcome.kind).toBe('existing');
    expect(onlyThread(h).notes).toBe(before.notes ?? '');
  });
});

describe('k0b8n.19: the ownership verdict, field by field', () => {
  test('reportCount keeps absent, zero, positive and malformed apart (rule 7)', () => {
    expect(readReportCountEvidence({})).toEqual({kind: 'absent'});
    expect(readReportCountEvidence({reportCount: 0})).toEqual({kind: 'zero'});
    expect(readReportCountEvidence({reportCount: 2})).toEqual({
      kind: 'positive',
      value: 2,
    });
    for (const raw of [null, '0', -1, 0.5, Number.NaN, Infinity, true]) {
      expect(readReportCountEvidence({reportCount: raw}).kind).toBe(
        'malformed',
      );
    }
  });

  test('reportedAt keeps absent, null, set and malformed apart', () => {
    expect(readReportedAtEvidence({})).toEqual({kind: 'absent'});
    expect(readReportedAtEvidence({reportedAt: null})).toEqual({kind: 'null'});
    expect(
      readReportedAtEvidence({reportedAt: '2026-09-20T01:22:16Z'}),
    ).toEqual({kind: 'set', value: '2026-09-20T01:22:16Z'});
    for (const raw of ['', '  ', 0, false, {}]) {
      expect(readReportedAtEvidence({reportedAt: raw}).kind).toBe('malformed');
    }
  });

  const marker = `${BACKFILL_DESCRIPTION_MARKER} — this session never reported.`;
  const owned = {reportCount: 0, reportedAt: null, source: 'backfill'};

  // [case, expected verdict, metadata, description]
  test.each<
    [string, BackfillOwnership['kind'], Record<string, unknown>, string]
  >([
    ['proven', 'owned', owned, marker],
    ['a report label', 'notBackfill', {...owned, source: 'report'}, marker],
    ['a start label', 'notBackfill', {...owned, source: 'start'}, marker],
    ['no label', 'notBackfill', {reportCount: 0, reportedAt: null}, marker],
    ['reportCount 1', 'reported', {...owned, reportCount: 1}, marker],
    [
      'a reportedAt stamp alone',
      'reported',
      {...owned, reportedAt: '2026-09-20T01:22:16Z'},
      marker,
    ],
    ['a malformed count', 'unproven', {...owned, reportCount: '1'}, marker],
    [
      'a malformed count beside a stamp',
      'unproven',
      {...owned, reportCount: 'x', reportedAt: '2026-09-20T01:22:16Z'},
      marker,
    ],
    ['a malformed stamp', 'unproven', {...owned, reportedAt: 7}, marker],
    [
      'no reportCount',
      'unproven',
      {reportedAt: null, source: 'backfill'},
      marker,
    ],
    ['no reportedAt', 'unproven', {reportCount: 0, source: 'backfill'}, marker],
    ['no marker', 'unproven', owned, 'GOAL: a report description'],
    ['a leading blank line', 'unproven', owned, `\n${marker}`],
  ])('%s → %s', (_label, expected, metadata, description) => {
    expect(backfillOwnership({description, metadata}).kind).toBe(expected);
  });

  test('a bead with no metadata at all is not a backfill bead', () => {
    expect(backfillOwnership({description: marker, metadata: null}).kind).toBe(
      'notBackfill',
    );
  });
});

// ---------------------------------------------------------------------------
// The board (K6)
// ---------------------------------------------------------------------------

describe('the board hides backfilled sessions by default (K6)', () => {
  const now = new Date('2026-09-19T12:00:00.000Z');
  const rows = () => [
    {
      id: 'jl-t1',
      metadata: {
        repo: 'home-base',
        reportedAt: '2026-09-19T11:00:00.000Z',
        source: 'report',
      },
      status: 'in_progress',
      title: 'a real report',
    },
    {
      id: 'jl-t2',
      metadata: {
        repo: 'home-base',
        source: 'backfill',
        startedAt: '2026-09-18T11:00:00.000Z',
      },
      status: 'open',
      // Deliberately does NOT contain the word "backfill": the tag assertion
      // below has to come from the renderer, not from the title.
      title: 'a session that ended quietly',
    },
  ];

  test('by default the backfilled row is folded away and COUNTED', () => {
    const data = buildBoard(rows(), [], now);

    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]?.id).toBe('jl-t1');
    expect(data.hiddenBackfilled).toBe(1);
    expect(data.hiddenContinued).toBe(0);
  });

  test('--all shows it, tagged so it is not mistaken for a live session', () => {
    const data = buildBoard(rows(), [], now, {includeBackfilled: true});
    expect(data.rows).toHaveLength(2);
    expect(data.hiddenBackfilled).toBe(0);
    expect(data.rows.find((row) => row.id === 'jl-t2')?.backfilled).toBe(true);

    const rendered = renderByRepo(data, 'thread');
    expect(rendered).toContain('a session that ended quietly');
    // The TAG, from the renderer — and not the "no report yet" row a
    // start-only thread gets, which would say a session is still in flight.
    expect(rendered).toContain('📼 backfill');
    expect(rendered).not.toContain('no report yet');
  });

  test('a backfilled thread with an OPEN ASK is never hidden', () => {
    const data = buildBoard(
      rows(),
      [
        {
          id: 'jl-t2.1',
          metadata: {priority: 0},
          parent: 'jl-t2',
          status: 'open',
          title: 'answer me',
        },
      ],
      now,
    );

    expect(data.rows).toHaveLength(2);
    expect(data.hiddenBackfilled).toBe(0);
  });

  test('the count line names the flag that shows them', () => {
    expect(backfilledHiddenLine(0)).toBeNull();
    expect(backfilledHiddenLine(1)).toBe(
      '1 backfilled session hidden (--all shows them)',
    );
    expect(backfilledHiddenLine(7)).toBe(
      '7 backfilled sessions hidden (--all shows them)',
    );
  });
});

// ---------------------------------------------------------------------------
// home-base-k0b8n.13 — a `claude -p` session is counted, never imported (K5)
// ---------------------------------------------------------------------------

const OTHER_SESSION = '5a1b2c3d-1111-4222-8333-444455556666';

describe('k0b8n.13: a claude -p session (entrypoint sdk-cli) is counted, never imported', () => {
  test('a -p transcript WITH a real prompt is skippedNonInteractive: no bead, no message log', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {
      entrypoint: 'sdk-cli',
      now,
      user: 'summarise this diff in one line',
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.scan.skippedNonInteractive).toBe(1);
    // It HAD a prompt: the no-user-message rule is not what skipped it.
    expect(summary.scan.skippedNoUserMessage).toBe(0);
    expect(summary.sessionsInWindow).toBe(0);
    expect(summary.created).toBe(0);
    expect(summary.failures).toEqual([]);
    expect(threads(h)).toHaveLength(0);
    expect(summary.messageLogs.written).toBe(0);
    expect(readMessageLog(SESSION, h.env).kind).toBe('missing');
  });

  test('a -p session gets NO message log, as live capture records none (syncSessionLogs)', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {entrypoint: 'sdk-cli', now, user: 'a -p probe'});

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(readMessageLog(SESSION, h.env).kind).toBe('missing');
    expect(summary.messageLogs).toEqual({
      carried: 0,
      failed: 0,
      messages: 0,
      unchanged: 0,
      written: 0,
    });
  });

  test('a --bg transcript (entrypoint cli) in the same run is still imported, bead and message log', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {entrypoint: 'sdk-cli', now, user: 'a -p probe'});
    writeSession(h, 1, {
      entrypoint: 'cli',
      now,
      sessionId: OTHER_SESSION,
      user: 'run the loop iteration',
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.scan.skippedNonInteractive).toBe(1);
    expect(summary.created).toBe(1);
    const bead = onlyThread(h);
    expect(metaOf(bead).sessionId).toBe(OTHER_SESSION);
    expect(metaOf(bead).entrypoint).toBe('cli');
    expect(bead.title).toBe('run the loop iteration');
    expect(readMessageLog(OTHER_SESSION, h.env).kind).toBe('read');
    expect(readMessageLog(SESSION, h.env).kind).toBe('missing');
  });

  test('an ABSENT or unrecognised entrypoint is imported as before: unknown is not evidence of a probe', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now, user: 'no entrypoint on any record'});
    writeSession(h, 1, {
      entrypoint: 'sdk-ts',
      now,
      sessionId: OTHER_SESSION,
      user: 'an entrypoint nobody measured',
    });

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.scan.skippedNonInteractive).toBe(0);
    expect(summary.created).toBe(2);
  });

  test('the summary line names the count', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {entrypoint: 'sdk-cli', now});

    const summary = await backfillThreads({
      days: 30,
      dryRun: true,
      env: h.env,
      now,
    });

    expect(describeBackfill(summary)).toContain(
      '0 skipped (no user message), 1 skipped (claude -p, non-interactive), 0 skipped (private), 0 unchanged',
    );
  });

  test('--json names the count', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {entrypoint: 'sdk-cli', now});

    const out = captureStdout();
    captureStderr();
    const exitCode = await runThreadBackfill({
      autoCommit: false,
      days: 30,
      env: h.env,
      json: true,
      now,
    });
    expect(exitCode).toBe(0);
    expect(out).toHaveLength(1);
    const parsed = JSON.parse(out[0] ?? '') as {
      created: number;
      scan: {skippedNonInteractive: number};
    };
    expect(parsed.scan.skippedNonInteractive).toBe(1);
    expect(parsed.created).toBe(0);
    expect(threads(h)).toHaveLength(0);
  });

  test('a -p session that ALREADY has a backfill bead is left exactly as it is', async () => {
    // The 27 existing sdk-cli beads in the real store (conductor decision,
    // 2026-09-26: leave them). The positive control is k0b8n.19's "a bead that
    // passes every check IS still refreshed": the same bead and transcript
    // without `sdk-cli` are rewritten.
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {
      assistant: 'the newest answer',
      entrypoint: 'sdk-cli',
      now,
    });
    seed(h, backfillBodied(now, {entrypoint: 'sdk-cli'}));
    const before = onlyThread(h);
    const logBefore = h.fake.read().log.length;

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.scan.skippedNonInteractive).toBe(1);
    expect(summary.refreshed).toBe(0);
    expect(onlyThread(h)).toEqual(before);
    // ONE bd command: the up-front list. Nothing was written to the bead.
    expect(h.fake.read().log.length - logBefore).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// home-base-zati3.1: a create takes the session's capture lock and re-checks
// (epic home-base-zati3, D2)
// ---------------------------------------------------------------------------

/** The thread bead a capture child files for a brand-new session, shaped like th-sa8a. */
function captureCreated(id: string): FakeIssue {
  return {
    description: '',
    id,
    metadata: {sessionId: SESSION, source: 'start'},
    notes: '',
    parent: null,
    status: 'in_progress',
    title: '(untitled) pretend-repo session 7f3c1e20',
    type: 'thread',
  };
}

function sessionThreads(h: Harness): FakeIssue[] {
  return threads(h).filter((issue) => metaOf(issue).sessionId === SESSION);
}

function lockPath(h: Harness): string {
  return captureLockPath(SESSION, h.env);
}

/** The bd commands of a run that looked one session up by id: the re-check. */
function lookups(h: Harness): string[] {
  return h.fake
    .read()
    .log.filter((line) =>
      line.includes(`--metadata-field sessionId=${SESSION}`),
    );
}

const lockHolders: {kill: () => void}[] = [];
afterEach(() => {
  for (const holder of lockHolders.splice(0)) holder.kill();
});

/**
 * Hold the session's capture lock the way a capture child does: the lock file
 * holds the pid of a LIVE process. Not this test's own pid, which the lock reads
 * as `self`; a `sleep`, killed after the test.
 */
function holdCaptureLock(h: Harness): number {
  const holder = Bun.spawn(['sleep', '30'], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  lockHolders.push(holder);
  mkdirSync(dirname(lockPath(h)), {recursive: true});
  writeFileSync(lockPath(h), String(holder.pid));
  return holder.pid;
}

describe('zati3.1: a create takes the capture lock and re-checks under it (D2)', () => {
  test('THE RACE (D1, 2026-11-21): a thread filed after the listing is found by the re-check, so the session keeps ONE bead', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    // A capture child files its bead after backfill's one listing and before
    // backfill's create, as th-sa8a did at 10:57:25Z.
    h.fake.write({
      ...h.fake.read(),
      createAfterThreadList: captureCreated('jl-capture'),
    });
    const out = captureStdout();
    captureStderr();

    const code = await runThreadBackfill({
      autoCommit: false,
      days: 30,
      env: h.env,
      json: true,
      now,
    });

    // Unfixed, backfill also created one from its stale listing (th-7o8y).
    expect(sessionThreads(h).map((issue) => issue.id)).toEqual(['jl-capture']);
    const summary = JSON.parse(out[0] ?? '') as BackfillSummary;
    expect(summary.created).toBe(0);
    expect(summary.createdMeanwhile).toHaveLength(1);
    expect(summary.createdMeanwhile[0]).toContain(SESSION);
    expect(summary.createdMeanwhile[0]).toContain('jl-capture');
    expect(summary.deferred).toEqual([]);
    expect(summary.failures).toEqual([]);
    expect(code).toBe(0);
    expect(describeBackfill(summary)).toContain(
      '0 deferred (capture lock held), 1 skipped (thread created meanwhile)',
    );
    // The other writer's bead is left exactly as it filed it.
    expect(sessionThreads(h)[0]).toEqual(captureCreated('jl-capture'));
    expect(existsSync(lockPath(h))).toBe(false);
  });

  test('a capture lock held by a LIVE process defers the create: nothing written, named as deferred, exit 0', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    const pid = holdCaptureLock(h);
    const out = captureStdout();
    const err = captureStderr();

    const code = await runThreadBackfill({
      autoCommit: false,
      days: 30,
      env: h.env,
      now,
    });

    expect(sessionThreads(h)).toHaveLength(0);
    expect(code).toBe(0);
    expect(out.join('\n')).toContain(
      '0 created, 0 refreshed, 0 skipped (no user message), 0 skipped (claude -p, non-interactive), 0 skipped (private), 0 unchanged, 1 deferred (capture lock held), 0 skipped (thread created meanwhile)',
    );
    const notes = err.filter((line) => line.includes('note: deferred'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(`session ${SESSION}`);
    expect(notes[0]).toContain(`running process ${pid}`);
    // A lock backfill did not take is never removed or overwritten.
    expect(readFileSync(lockPath(h), 'utf8')).toBe(String(pid));
    // No re-check and no create: the lock was the whole answer.
    expect(lookups(h)).toEqual([]);
    expect(
      h.fake.read().log.filter((line) => line.startsWith('create')),
    ).toEqual([]);
  });

  test('a lock whose holder cannot be told is deferred too, and says why', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    mkdirSync(dirname(lockPath(h)), {recursive: true});
    writeFileSync(lockPath(h), 'not-a-pid');

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(sessionThreads(h)).toHaveLength(0);
    expect(summary.created).toBe(0);
    expect(summary.deferred).toHaveLength(1);
    expect(summary.deferred[0]).toContain('does not hold a pid');
    expect(summary.failures).toEqual([]);
    expect(readFileSync(lockPath(h), 'utf8')).toBe('not-a-pid');
  });

  test('the lock is gone after a create, and the re-check ran before the create', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.created).toBe(1);
    expect(sessionThreads(h)).toHaveLength(1);
    expect(existsSync(lockPath(h))).toBe(false);
    const log = h.fake.read().log;
    const recheck = log.findIndex((line) =>
      line.includes(`--metadata-field sessionId=${SESSION}`),
    );
    const create = log.findIndex((line) => line.startsWith('create '));
    expect(recheck).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(recheck);
  });

  test('the lock is gone after a create that FAILS, and the failure is NOT RECORDED loud', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    h.fake.write({...h.fake.read(), failThreadCreate: true});

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(summary.created).toBe(0);
    expect(threads(h)).toHaveLength(0);
    expect(summary.failures.join('\n')).toContain(
      `NOT RECORDED — session ${SESSION}`,
    );
    expect(existsSync(lockPath(h))).toBe(false);
  });

  test('a re-check that FAILS creates nothing, is a failure line, and releases the lock', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    h.fake.write({...h.fake.read(), failThreadLookupFor: SESSION});

    const summary = await backfillThreads({days: 30, env: h.env, now});

    expect(threads(h)).toHaveLength(0);
    expect(summary.created).toBe(0);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]).toContain(`NOT RECORDED — session ${SESSION}`);
    expect(summary.failures[0]).toContain('re-check');
    expect(existsSync(lockPath(h))).toBe(false);
  });

  test('--dry-run takes no lock and does no re-check: a held lock changes nothing', async () => {
    const h = harness();
    const now = new Date();
    writeSession(h, 1, {now});
    const pid = holdCaptureLock(h);

    const summary = await backfillThreads({
      days: 30,
      dryRun: true,
      env: h.env,
      now,
    });

    expect(summary.created).toBe(1);
    expect(summary.deferred).toEqual([]);
    expect(summary.createdMeanwhile).toEqual([]);
    expect(lookups(h)).toEqual([]);
    expect(threads(h)).toHaveLength(0);
    expect(readFileSync(lockPath(h), 'utf8')).toBe(String(pid));
  });
});
