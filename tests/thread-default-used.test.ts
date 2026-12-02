/**
 * home-base-qzftf.34: a question whose default a session used because Justin
 * did not answer in time.
 *
 * - DU1/DU2 `thread default-used` (default-used.ts): the mark, the dry run,
 *   and every refusal, each from a real br database, with the source read
 *   afterwards so a refusal is shown to have written nothing.
 * - AC2: once marked, `thread status` and `thread inbox --json` no longer list
 *   the question.
 * - DU3: What to mark names an open question whose timer ran out, with its
 *   command, and nothing for one whose timer has not.
 * - DU4 `thread defaults-used` (defaults-used.ts): by chain and by request.
 * - DU5: `thread answer` on a default-used question, by bead id, by Q id and
 *   relayed, and `thread answers` showing the default that was used.
 *
 * One throwaway repo with a real br and a session bead filed the way the
 * capture hook files it; questions are filed with the real `fileAsk`. Every
 * bead carries the test-data marker in its title and body. Time is moved by
 * passing `now`, never by editing created_at.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  writeFileSync,
} from 'fs';
import {join} from 'path';

import {runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {describeAnswersOutcome, readAnswers} from '../src/thread/answers';
import {fileAsk, validateAsk} from '../src/thread/ask';
import {
  answerAfterDefaultReason,
  ANSWERED_AFTER_DEFAULT_LABEL,
  DEFAULT_USED_LABEL,
  DEFAULT_WAITS_LABEL,
  defaultUsedReason,
  parseAnswerAfterDefault,
  parseDefaultUsedReason,
  timeoutDeadline,
} from '../src/thread/ask-format';
import {markDefaultUsed} from '../src/thread/default-used';
import {defaultUsedCheck} from '../src/thread/default-used-rule';
import {defaultsUsedLines, listDefaultsUsed} from '../src/thread/defaults-used';
import {fileRequest} from '../src/thread/request';
import {answerSessionQuestions} from '../src/thread/session-answer';
import {ensureSessionBead} from '../src/thread/session-bead';
import {inboxJson, readInbox} from '../src/thread/session-inbox';
import {
  loadSessionReport,
  markLine,
  renderThreadStatus,
} from '../src/thread/session-report';
import {whatToMark} from '../src/thread/session-status';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const MARKER = '[TEST_DATA_DELETABLE d1bee35d-aa9a-424c-ab8e-bf1dea1653cb ]';
const SESSION = '9e0000d5-aaaa-4bbb-8ccc-0123456789ab';
const SLOW = 60_000;
const HOUR = 3_600_000;
const DEFAULT = `I go on. ${MARKER}`;

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

type Env = Record<string, string | undefined>;
interface World {
  env: Env;
  repo: string;
  sandbox: Sandbox;
  sessionBead: string;
}

/**
 * Write the test user config's thread section: `enabled` and `sessionBeads`
 * on, plus `extra` (home-base-qzftf.34.2 F1: `defaultUsedPrompt`).
 */
function writeUserThread(
  xdg: string,
  extra: Record<string, unknown> = {},
): void {
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {thread: {enabled: true, sessionBeads: true, ...extra}},
    }),
  );
}

function world(thread: Record<string, unknown> = {}): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  writeUserThread(join(sb.path, 'xdg'), thread);
  const env: Env = {
    CHORES_STATE_DIR: join(sb.path, 'chores-state'),
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    // This suite may run in a session a handoff started: its launch must not
    // read as the test session's own (pkg/justin-sdk/CLAUDE.md, gotchas).
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    VITALS_STATE_DIR: join(sb.path, 'vitals-state'),
    XDG_CONFIG_HOME: join(sb.path, 'xdg'),
  };
  const repo = initRepo(sb, 'home-repo', {'README.md': '# home\n'});
  const init = runBr(repo, ['init', '--prefix', 'du', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const at = new Date();
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: at.toISOString(), text: `Session home ${MARKER}`},
    now: at,
    sessionId: SESSION,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  return {env, repo, sandbox: sb, sessionBead: filed.beadId};
}

/**
 * home-base-qzftf.34.2 F3: a second repo with a real br and a session bead of
 * its own, so the sessions index knows its export. Returns its export path.
 */
function secondRepo(w: World, name: string): string {
  const repo = initRepo(w.sandbox, name, {'README.md': `# ${name}\n`});
  const init = runBr(repo, ['init', '--prefix', 'ot', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const at = new Date();
  const filed = ensureSessionBead({
    cwd: repo,
    env: w.env,
    firstPrompt: {at: at.toISOString(), text: `Session ${name} ${MARKER}`},
    now: at,
    sessionId: '9e0000d7-aaaa-4bbb-8ccc-0123456789ab',
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  return join(repo, '.beads', 'issues.jsonl');
}

function show(repo: string, id: string): Record<string, unknown> {
  const shown = runBr(repo, ['show', id, '--json']);
  if (!shown.ok) throw new Error(`br show ${id} failed: ${shown.stderr}`);
  const parsed: unknown = JSON.parse(shown.stdout);
  const issue: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
  return issue as Record<string, unknown>;
}

function labelsOf(repo: string, id: string): string[] {
  const labels = show(repo, id).labels;
  return Array.isArray(labels) ? labels.map(String) : [];
}

interface Asked {
  createdAt: Date;
  id: string;
  shortId: null | string;
}

async function ask(
  w: World,
  priority: string,
  title: string,
  extra: {
    defaultWaits?: boolean;
    do?: boolean;
    riskyDefault?: boolean;
    timeout?: string;
    to?: string;
  } = {},
): Promise<Asked> {
  const outcome = await fileAsk({
    approve: false,
    context: [`Context for ${title} ${MARKER}`],
    cwd: w.repo,
    default: priority === '0' ? null : DEFAULT,
    defaultWaits: extra.defaultWaits ?? false,
    do: extra.do ?? false,
    env: w.env,
    header: null,
    options: [],
    priority,
    question: `${title} ${MARKER}`,
    recommend: null,
    riskyDefault: extra.riskyDefault ?? false,
    sessionId: null,
    timeout: extra.timeout ?? null,
    to: extra.to ?? null,
  });
  if (outcome.kind !== 'filed') {
    throw new Error(`ask: ${JSON.stringify(outcome)}`);
  }
  const created = show(w.repo, outcome.id).created_at;
  return {
    createdAt: new Date(String(created)),
    id: outcome.id,
    shortId: outcome.shortId,
  };
}

/** The time `hours` after the question was filed. */
function after(question: Asked, hours: number): Date {
  return new Date(question.createdAt.getTime() + hours * HOUR);
}

/** The question's source is untouched: still open, no default-used label. */
function expectUntouched(w: World, id: string): void {
  expect(show(w.repo, id).status).toBe('open');
  expect(labelsOf(w.repo, id)).not.toContain(DEFAULT_USED_LABEL);
}

function mark(w: World, question: Asked, hours: number, dryRun = false) {
  return markDefaultUsed({
    dryRun,
    env: w.env,
    id: question.id,
    now: after(question, hours),
    sessionId: null,
  });
}

describe('the close reasons (DU1, DU5), pure', () => {
  const du = defaultUsedReason({
    deadline: '2026-12-01T10:00:00.000Z',
    defaultText: 'I use Postgres (the one already running)',
    session: 'home-base-abc12',
    usedAt: '2026-12-01T11:30:00.000Z',
  });

  test('a default-used reason reads back whole, parentheses in the default included', () => {
    expect(du).toBe(
      'default used: I use Postgres (the one already running) (no answer by 2026-12-01T10:00:00.000Z; home-base-abc12 went ahead at 2026-12-01T11:30:00.000Z)',
    );
    expect(parseDefaultUsedReason(du)).toEqual({
      deadline: '2026-12-01T10:00:00.000Z',
      defaultText: 'I use Postgres (the one already running)',
      session: 'home-base-abc12',
      usedAt: '2026-12-01T11:30:00.000Z',
    });
    expect(parseDefaultUsedReason(`answer: ${du}`)).toBeNull();
    expect(parseDefaultUsedReason('default used: no tail')).toBeNull();
  });

  test('an answer after the default reads back, even when his text holds the separator', () => {
    const text = 'use SQLite (earlier: default used: nothing) instead';
    const reason = answerAfterDefaultReason(text, du);
    expect(parseAnswerAfterDefault(reason)?.text).toBe(text);
    expect(parseAnswerAfterDefault(reason)?.earlier).toBe(du);
    expect(parseAnswerAfterDefault(`answer: ${text}`)).toBeNull();
  });

  test('a created time that cannot be read is timerUnreadable, never "ran out" (rule 7)', () => {
    const check = defaultUsedCheck(
      {
        closeReason: null,
        createdAt: '2026-12-01 10:00',
        description: `Form: answer\n\nDefault: ${DEFAULT}`,
        id: 'x-1',
        labels: ['ask'],
        priority: 2,
        status: 'open',
      },
      Date.parse('2030-01-01T00:00:00Z'),
    );
    expect(check.kind).toBe('timerUnreadable');
    expect(timeoutDeadline('2026-12-01 10:00', 24)).toBeNull();
  });
});

describe('thread default-used (DU1, DU2)', () => {
  test(
    'a P2 whose timer ran out is closed with the mark and labelled default-used; the dry run before it wrote nothing',
    async () => {
      const w = world();
      const q = await ask(w, '2', 'Which database for the export?');
      const dry = mark(w, q, 25, true);
      expect(dry.exitCode).toBe(0);
      expect(dry.json.written).toBe(false);
      expectUntouched(w, q.id);

      const outcome = mark(w, q, 25);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.json.written).toBe(true);
      const deadline = after(q, 24).toISOString();
      const expected = defaultUsedReason({
        deadline,
        defaultText: DEFAULT,
        session: w.sessionBead,
        usedAt: after(q, 25).toISOString(),
      });
      expect(outcome.json.closeReason).toBe(expected);
      expect(dry.json.closeReason).toBe(expected);
      expect(outcome.json.sessionBead).toBe(w.sessionBead);
      const source = show(w.repo, q.id);
      expect(source.status).toBe('closed');
      expect(source.close_reason).toBe(expected);
      expect(labelsOf(w.repo, q.id)).toContain(DEFAULT_USED_LABEL);
    },
    SLOW,
  );

  test(
    'each refusal writes nothing: P0, P1, P4, do, risky-default, not run out, unreadable timer, closed',
    async () => {
      const w = world();
      const cases: {expect: RegExp; q: Asked}[] = [
        {
          expect: /is a P0: it has no default/,
          q: await ask(w, '0', 'Stop question'),
        },
        {
          expect: /is a P1: its default is never taken without him/,
          q: await ask(w, '1', 'Blocking question'),
        },
        {
          expect: /is a P4: it has no default to take/,
          q: await ask(w, '4', 'FYI question'),
        },
        {
          expect: /is a do question/,
          q: await ask(w, '2', 'Test it on the phone', {do: true}),
        },
        {
          expect: /is labelled risky-default/,
          q: await ask(w, '3', 'Delete the old export?', {riskyDefault: true}),
        },
      ];
      for (const entry of cases) {
        const outcome = mark(w, entry.q, 1000);
        expect(outcome.exitCode).toBe(1);
        expect(outcome.json.refused).toBe(true);
        expect(outcome.json.reason ?? '').toMatch(entry.expect);
        expect(outcome.json.reason ?? '').toContain('Nothing was written.');
        expectUntouched(w, entry.q.id);
      }

      const early = await ask(w, '2', 'Not yet run out');
      const notYet = mark(w, early, 23);
      expect(notYet.exitCode).toBe(1);
      expect(notYet.json.reason ?? '').toContain(
        `timer has not run out: it runs out at ${after(early, 24).toISOString()}`,
      );
      expectUntouched(w, early.id);

      const broken = await ask(w, '3', 'Broken timer');
      const added = runBr(w.repo, [
        'update',
        broken.id,
        '--add-label',
        'timeout:abc',
      ]);
      expect(added.ok).toBe(true);
      const unreadable = mark(w, broken, 1000);
      expect(unreadable.exitCode).toBe(1);
      expect(unreadable.json.reason ?? '').toContain(
        'timer cannot be read: the question carries 2 timeout labels (timeout:24h, timeout:abc)',
      );
      expectUntouched(w, broken.id);

      const answered = await ask(w, '2', 'Already answered');
      const closed = runBr(w.repo, [
        'close',
        answered.id,
        '--reason',
        'answer: use SQLite',
      ]);
      expect(closed.ok).toBe(true);
      const refusedClosed = mark(w, answered, 25);
      expect(refusedClosed.exitCode).toBe(1);
      expect(refusedClosed.json.reason ?? '').toContain(
        'is already closed (answer: use SQLite)',
      );
      expect(show(w.repo, answered.id).close_reason).toBe('answer: use SQLite');
      expect(labelsOf(w.repo, answered.id)).not.toContain(DEFAULT_USED_LABEL);
    },
    SLOW * 2,
  );

  test(
    'a session that cannot be told is refused, and nothing is written',
    async () => {
      const w = world();
      const q = await ask(w, '2', 'No session to name');
      const outcome = markDefaultUsed({
        dryRun: false,
        env: {...w.env, CLAUDE_CODE_SESSION_ID: ''},
        id: q.id,
        now: after(q, 25),
        sessionId: null,
      });
      expect(outcome.exitCode).toBe(1);
      expect(outcome.json.reason ?? '').toContain(
        'which session is going ahead could not be told',
      );
      expectUntouched(w, q.id);
    },
    SLOW,
  );
});

describe('a default that waits for his answer is never used (home-base-qzftf.34.2 F2)', () => {
  const base = {
    approve: false,
    context: [],
    default: DEFAULT,
    defaultWaits: true,
    do: false,
    header: null,
    options: [],
    priority: '2',
    question: `Turn the sync on? ${MARKER}`,
    recommend: null,
  };

  test('thread ask --default-waits is refused on a P0, a P4 and --do, and accepted on a P1 to P3', () => {
    const p0 = validateAsk({...base, default: null, priority: '0'});
    expect(p0.ok).toBe(false);
    expect(p0.ok ? '' : p0.reason).toContain(
      '--default-waits marks a default that waits for Justin, and a P0 has no default',
    );
    const p4 = validateAsk({...base, priority: '4'});
    expect(p4.ok ? '' : p4.reason).toContain('and a P4 is FYI');
    const doQ = validateAsk({...base, do: true});
    expect(doQ.ok ? '' : doQ.reason).toContain(
      '--default-waits is refused with --do',
    );
    for (const priority of ['1', '2', '3']) {
      const ok = validateAsk({...base, priority});
      expect(ok.ok && ok.defaultWaits).toBe(true);
    }
    const without = validateAsk({...base, defaultWaits: false});
    expect(without.ok && without.defaultWaits).toBe(false);
  });

  test(
    'the question is labelled default-waits; thread default-used refuses it after its timer ran out, writing nothing; What to mark never names it with the knob on',
    async () => {
      const w = world({defaultUsedPrompt: true});
      const waits = await ask(w, '2', 'Turn the sync on?', {
        defaultWaits: true,
      });
      const builds = await ask(w, '3', 'Which export format?');
      expect(labelsOf(w.repo, waits.id)).toContain(DEFAULT_WAITS_LABEL);
      expect(labelsOf(w.repo, builds.id)).not.toContain(DEFAULT_WAITS_LABEL);
      // Its timer is the usual 24 hours: only the mark changes.
      expect(labelsOf(w.repo, waits.id)).toContain('timeout:24h');

      const now = after(waits, 25);
      const loaded = await loadSessionReport({
        asIfYielded: false,
        cwd: w.repo,
        env: w.env,
        now,
        selector: null,
        sessionId: null,
      });
      if (loaded.kind !== 'loaded') throw new Error(loaded.kind);
      const named = whatToMark(loaded.model, loaded.status, loaded.created, {
        now: now.getTime(),
      })
        .filter((item) => item.kind === 'defaultTimerRanOut')
        .map((item) =>
          item.kind === 'defaultTimerRanOut' ? item.bead.id : '',
        );
      expect(named).toContain(builds.id);
      expect(named).not.toContain(waits.id);
      const status = renderThreadStatus(loaded, {now, style: PLAIN_STYLE});
      expect(status).toContain(`thread default-used ${builds.id}`);
      expect(status).not.toContain(`thread default-used ${waits.id}`);
      expect(status).toContain(
        'A default that waits for his answer (it builds or changes nothing until he answers) is never used: leave the question open.',
      );

      const refused = mark(w, waits, 25);
      expect(refused.exitCode).toBe(1);
      expect(refused.json.reason ?? '').toContain(
        'is labelled default-waits: its default builds nothing until he answers, so it is never used; leave the question open',
      );
      expect(refused.json.reason ?? '').toContain('Nothing was written.');
      expectUntouched(w, waits.id);
    },
    SLOW,
  );
});

describe('the knob componentConfig.thread.defaultUsedPrompt (home-base-qzftf.34.2 F1)', () => {
  test(
    'absent: thread status names no default-used item; true in the user file: it does; false in the repo file over true in the user file: none again',
    async () => {
      const w = world();
      const ran = await ask(w, '2', 'Knob question');
      const now = after(ran, 25);
      const status = async (): Promise<string> => {
        const loaded = await loadSessionReport({
          asIfYielded: false,
          cwd: w.repo,
          env: w.env,
          now,
          selector: null,
          sessionId: null,
        });
        if (loaded.kind !== 'loaded') throw new Error(loaded.kind);
        return renderThreadStatus(loaded, {now, style: PLAIN_STYLE});
      };
      const xdg = String(w.env.XDG_CONFIG_HOME);

      // Absent: the default, off. The question is still listed as open.
      const absent = await status();
      expect(absent).toContain('Knob question');
      expect(absent).not.toContain('thread default-used');
      expect(absent).not.toContain('before its timer ran out');

      writeUserThread(xdg, {defaultUsedPrompt: true});
      const on = await status();
      expect(on).toContain(`thread default-used ${ran.id}`);
      expect(on).toContain('before its timer ran out');

      // The repo file is read after the user file, so its false wins.
      writeFileSync(
        join(w.repo, 'justin-sdk.config.json'),
        JSON.stringify({
          componentConfig: {thread: {defaultUsedPrompt: false}},
        }),
      );
      const repoOff = await status();
      expect(repoOff).toContain('Knob question');
      expect(repoOff).not.toContain('thread default-used');

      // `thread default-used` itself works with the knob off.
      expect(mark(w, ran, 25).exitCode).toBe(0);
    },
    SLOW,
  );
});

describe('after the mark (AC2, DU3, DU4)', () => {
  test(
    'thread status and thread inbox --json list the open question, and no longer list it once marked; What to mark names only the one whose timer ran out',
    async () => {
      const w = world({defaultUsedPrompt: true});
      const ran = await ask(w, '2', 'Ran out question');
      const fresh = await ask(w, '3', 'Fresh question', {timeout: '72h'});
      const now = after(ran, 25);

      const load = async () => {
        const loaded = await loadSessionReport({
          asIfYielded: false,
          cwd: w.repo,
          env: w.env,
          now,
          selector: null,
          sessionId: null,
        });
        if (loaded.kind !== 'loaded') throw new Error(loaded.kind);
        return loaded;
      };
      const inbox = async (): Promise<number> => {
        const read = await readInbox({
          cwd: w.repo,
          days: 30,
          env: w.env,
          now,
          repo: null,
        });
        if (read.kind !== 'read') throw new Error(read.reason);
        const json = JSON.parse(JSON.stringify(inboxJson(read.read))) as {
          sessions: {counts: {optional: number}}[];
        };
        return json.sessions[0]?.counts.optional ?? -1;
      };

      // DU3: before the mark, What to mark names the one that ran out.
      const before = await load();
      const marks = whatToMark(before.model, before.status, before.created, {
        now: now.getTime(),
      });
      const ranItems = marks.filter(
        (item) => item.kind === 'defaultTimerRanOut',
      );
      expect(
        ranItems.map(
          (item) => item.kind === 'defaultTimerRanOut' && item.bead.id,
        ),
      ).toEqual([ran.id]);
      const [ranItem] = ranItems;
      if (ranItem == null) throw new Error('no defaultTimerRanOut item');
      const line = markLine(ranItem);
      expect(line.code).toContain(`thread default-used ${ran.id}`);
      expect(JSON.stringify(marks)).not.toContain(fresh.id);
      // Without a time to judge at, nothing is judged.
      expect(
        whatToMark(before.model, before.status, before.created).filter(
          (item) => item.kind === 'defaultTimerRanOut',
        ),
      ).toEqual([]);
      const statusBefore = renderThreadStatus(before, {
        now,
        style: PLAIN_STYLE,
      });
      expect(statusBefore).toContain(`thread default-used ${ran.id}`);
      expect(statusBefore).toContain('Ran out question');
      // The inbox counts its open questions: both, then only the fresh one.
      expect(await inbox()).toBe(2);

      expect(mark(w, ran, 25).exitCode).toBe(0);

      // AC2: gone from the status report and the inbox JSON.
      const afterMark = await load();
      const statusAfter = renderThreadStatus(afterMark, {
        now,
        style: PLAIN_STYLE,
      });
      expect(statusAfter).not.toContain('Ran out question');
      expect(statusAfter).not.toContain(`thread default-used ${ran.id}`);
      expect(statusAfter).toContain('Fresh question');
      expect(await inbox()).toBe(1);
    },
    SLOW,
  );

  test(
    'thread defaults-used lists it with the default, when and the session, and filters by chain and by request',
    async () => {
      const w = world();
      // Filed before the request: thread ask links a question to the
      // session's only open request by default.
      const loose = await ask(w, '3', 'Filed for nothing');
      const request = await fileRequest({
        bead: null,
        cwd: w.repo,
        doneWhen: null,
        env: w.env,
        here: false,
        sessionId: null,
        title: `Build the nightly export ${MARKER}`,
      });
      if (request.kind !== 'filed') throw new Error(request.kind);
      const onRequest = await ask(w, '2', 'Filed for the request', {
        to: request.id,
      });
      await ask(w, '2', 'Left open');
      expect(mark(w, onRequest, 30).exitCode).toBe(0);
      expect(mark(w, loose, 26).exitCode).toBe(0);

      const all = listDefaultsUsed({chain: null, env: w.env, request: null});
      expect(all.problems).toEqual([]);
      expect(all.exitCode).toBe(0);
      // Newest first; the open one is not listed.
      expect(all.entries.map((entry) => entry.questionBead)).toEqual([
        onRequest.id,
        loose.id,
      ]);
      const [first] = all.entries;
      expect(first?.defaultText).toBe(DEFAULT);
      expect(first?.sessionBead).toBe(w.sessionBead);
      expect(first?.usedAt).toBe(after(onRequest, 30).toISOString());
      expect(first?.deadline).toBe(after(onRequest, 24).toISOString());
      expect(first?.requests).toEqual([request.id]);

      const byRequest = listDefaultsUsed({
        chain: null,
        env: w.env,
        request: request.id,
      });
      expect(byRequest.entries.map((entry) => entry.questionBead)).toEqual([
        onRequest.id,
      ]);

      const byChain = listDefaultsUsed({
        chain: w.sessionBead,
        cwd: w.repo,
        env: w.env,
        request: null,
      });
      expect(byChain.problems).toEqual([]);
      expect(byChain.entries).toHaveLength(2);
      const otherChain = listDefaultsUsed({
        chain: '9e0000d6-aaaa-4bbb-8ccc-0123456789ab',
        cwd: w.repo,
        env: w.env,
        request: null,
      });
      expect(otherChain.entries).toEqual([]);
      expect(otherChain.exitCode).not.toBe(0);
    },
    SLOW,
  );
});

describe('thread defaults-used names each repo it could not read (home-base-qzftf.34.2 F3)', () => {
  test(
    'every repo read: the none-found line, with the count; an unreadable export or a broken line naming the label: that repo named with why, the count, exit 1, and never the none-found line',
    () => {
      const w = world();
      const otherExport = secondRepo(w, 'other-repo');
      expect(existsSync(otherExport)).toBe(true);
      const list = () =>
        listDefaultsUsed({chain: null, env: w.env, request: null});
      const NONE = 'No question has had its default used';

      const clean = list();
      expect(clean.unread).toEqual([]);
      expect(clean.problems).toEqual([]);
      expect(clean.exitCode).toBe(0);
      expect(clean.readRepos).toBe(2);
      expect(defaultsUsedLines(clean)).toEqual([
        'No question has had its default used (all 2 repos read).',
      ]);

      // A read the OS refuses, as the sandbox refuses one.
      chmodSync(otherExport, 0o000);
      try {
        const denied = list();
        expect(denied.exitCode).toBe(1);
        expect(denied.readRepos).toBe(1);
        expect(denied.unread.map((entry) => entry.repo)).toEqual([
          'other-repo',
        ]);
        expect(denied.unread[0]?.path).toBe(otherExport);
        const text = defaultsUsedLines(denied).join('\n');
        expect(text).not.toContain(NONE);
        expect(defaultsUsedLines(denied)[0]).toBe(
          'No question found whose default was used, but 1 repo could not be read (below), so there may be some.',
        );
        expect(text).toContain(
          '⚠️ 1 repo could not be read, so the list may be missing questions:',
        );
        expect(text).toContain(`  other-repo: could not read ${otherExport}`);
        // The reason already names the path; it is not added again.
        expect(text).not.toContain(`(${otherExport})`);
      } finally {
        chmodSync(otherExport, 0o644);
      }

      // A line that names the label and does not parse may be such a question.
      appendFileSync(
        otherExport,
        `{"id":"ot-zz","labels":["default-used"] ${MARKER}\n`,
      );
      const broken = list();
      expect(broken.exitCode).toBe(1);
      expect(broken.unread).toHaveLength(1);
      expect(broken.unread[0]?.repo).toBe('other-repo');
      expect(broken.unread[0]?.reason).toContain(
        'names the label default-used and is not a bead record',
      );
      const brokenText = defaultsUsedLines(broken).join('\n');
      expect(brokenText).not.toContain(NONE);
      expect(brokenText).toContain(`(${otherExport})`);
    },
    SLOW,
  );
});

describe('an answer after the default was used (DU5)', () => {
  test(
    'by bead id, by Q id and relayed: the close reason keeps the mark, both labels are on it, and thread answers shows the default used',
    async () => {
      const w = world();
      const byBead = await ask(w, '2', 'Answered by bead id');
      const byShort = await ask(w, '3', 'Answered by Q id');
      const relayed = await ask(w, '2', 'Answered by relay');
      for (const q of [byBead, byShort, relayed]) {
        expect(mark(w, q, 25).exitCode).toBe(0);
      }
      const marked = String(show(w.repo, byBead.id).close_reason);

      const one = await answerSessionQuestions({
        ask: byBead.id,
        cwd: w.repo,
        env: w.env,
        selector: null,
        sessionId: null,
        style: PLAIN_STYLE,
        text: 'Use SQLite instead',
      });
      expect(one.kind).toBe('answeredOne');
      expect(show(w.repo, byBead.id).status).toBe('closed');
      expect(show(w.repo, byBead.id).close_reason).toBe(
        answerAfterDefaultReason('Use SQLite instead', marked),
      );
      expect(labelsOf(w.repo, byBead.id)).toContain(DEFAULT_USED_LABEL);
      expect(labelsOf(w.repo, byBead.id)).toContain(
        ANSWERED_AFTER_DEFAULT_LABEL,
      );

      if (byShort.shortId == null) throw new Error('no Q id was given');
      const short = await answerSessionQuestions({
        ask: byShort.shortId,
        cwd: w.repo,
        env: w.env,
        selector: null,
        sessionId: null,
        style: PLAIN_STYLE,
        text: 'Fine as it is',
      });
      expect(short).toMatchObject({id: byShort.id, kind: 'answeredOne'});
      expect(
        parseAnswerAfterDefault(String(show(w.repo, byShort.id).close_reason))
          ?.text,
      ).toBe('Fine as it is');

      const relay = await answerSessionQuestions({
        ask: relayed.id,
        cwd: w.repo,
        env: w.env,
        relay: true,
        selector: null,
        sessionId: null,
        style: PLAIN_STYLE,
        text: 'Relayed answer',
      });
      expect(relay.kind).toBe('relayed');
      expect(
        parseAnswerAfterDefault(String(show(w.repo, relayed.id).close_reason))
          ?.text,
      ).toBe('Relayed answer');

      // A second answer is refused: it is no longer closed as default used.
      const again = await answerSessionQuestions({
        ask: byBead.id,
        cwd: w.repo,
        env: w.env,
        selector: null,
        sessionId: null,
        style: PLAIN_STYLE,
        text: 'Changed my mind again',
      });
      expect(again.kind).toBe('failed');

      const answers = await readAnswers({
        all: false,
        cwd: w.repo,
        env: w.env,
        sessionId: null,
        style: PLAIN_STYLE,
      });
      if (answers.kind !== 'read') throw new Error(answers.kind);
      expect(answers.answered.map((entry) => entry.issue.id).sort()).toEqual(
        [byBead.id, byShort.id, relayed.id].sort(),
      );
      const text = describeAnswersOutcome(answers, PLAIN_STYLE).lines.join(
        '\n',
      );
      expect(text).toContain("Justin's answer: Use SQLite instead");
      expect(text).toContain(
        `He answered after the default was used: ${DEFAULT} (${w.sessionBead} went ahead at ${after(byBead, 25).toISOString()})`,
      );
      expect(text).toContain(
        'If his answer differs from that default, file a request to change what the default built',
      );
      expect(
        listDefaultsUsed({chain: null, env: w.env, request: null}).entries.find(
          (entry) => entry.questionBead === byBead.id,
        )?.answerAfter,
      ).toBe('Use SQLite instead');
    },
    SLOW,
  );
});
