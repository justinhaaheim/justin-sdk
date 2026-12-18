/**
 * home-base-5igc3.97 D10(a), the writers the second player of
 * home-base-5igc3.97.2 gated: a session of a private repo never writes into
 * ANOTHER repo's beads store, says why, and does not report the write as done;
 * a public session still writes. One private and one public test per path, in
 * two real br repos: `life` (the writing session's, private or not) and
 * `other` (where the target lives).
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {join} from 'path';

import {brShow, runBr} from '../src/beads/br';
import {ASK_LABEL} from '../src/thread/ask-format';
import {setChainPriority} from '../src/thread/chain-priority-command';
import {crossStoreWrite} from '../src/thread/cross-store';
import {pickUpHandoff} from '../src/thread/handoff-pickup';
import {itemArchive} from '../src/thread/item-archive';
import {OVERARCHING_LABEL} from '../src/thread/overarching';
import {assignMissingQuestionIds} from '../src/thread/question-id-assign';
import {labelQuestion} from '../src/thread/question-label';
import {relayAnswer} from '../src/thread/question-relay';
import {fileRequest, renameSession} from '../src/thread/request';
import {answerSessionQuestions} from '../src/thread/session-answer';
import {
  CONTINUED_BY_LABEL_PREFIX,
  CONTINUES_LABEL_PREFIX,
  ensureSessionBead,
  SPAWNED_BY_SESSION_ENV,
} from '../src/thread/session-bead';
import {closeSession} from '../src/thread/session-marks';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

/** The writing session: its bead is in `life`. */
const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';
/** A session of `other`, whose beads the writer reaches. */
const OTHER = '0babe000-1111-4222-8333-444455556666';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface Fixture {
  env: Record<string, string | undefined>;
  life: string;
  other: string;
  /** OTHER's session bead in `other`. */
  otherBead: string;
  /** SESSION's session bead in `life`. */
  ownBead: string;
}

function beadsRepo(sb: Sandbox, name: string, prefix: string): string {
  const root = initRepo(sb, name, {'README.md': `# ${name}\n`});
  const init = runBr(root, ['init', '--prefix', prefix, '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  return root;
}

function brIn(root: string, args: string[]): string {
  const ran = runBr(root, args);
  if (!ran.ok) throw new Error(`br ${args[0]} failed: ${ran.reason ?? '?'}`);
  return ran.stdout.trim();
}

function shown(root: string, id: string) {
  const read = brShow({db: join(root, '.beads', 'beads.db')}, id);
  if (read.kind !== 'ok') throw new Error(`br show ${id}: ${read.kind}`);
  return read.issue;
}

function sessionBead(
  env: Fixture['env'],
  cwd: string,
  sessionId: string,
): string {
  const made = ensureSessionBead({
    cwd,
    env: {...env, CLAUDE_CODE_SESSION_ID: sessionId},
    firstPrompt: {at: '2026-12-18T09:00:00.000Z', text: 'Build the thing'},
    now: new Date('2026-12-18T09:00:01.000Z'),
    sessionId,
  });
  if (made.kind !== 'created') throw new Error(JSON.stringify(made));
  return made.beadId;
}

/** Two repos, each with a session bead; `life` private when asked. */
function fixture(private_: boolean): Fixture {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const life = beadsRepo(sb, 'life', 'jl');
  const other = beadsRepo(sb, 'other', 'hb');
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {
          enabled: true,
          sessionBeads: true,
          ...(private_ ? {privateRepos: [life]} : {}),
        },
      },
    }),
  );
  const env: Fixture['env'] = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    [SPAWNED_BY_SESSION_ENV]: '',
    XDG_CONFIG_HOME: xdg,
  };
  const otherBead = sessionBead(env, other, OTHER);
  const ownBead = sessionBead(env, life, SESSION);
  return {env, life, other, otherBead, ownBead};
}

/** An open question of OTHER's session, in `other`. */
function otherQuestion(f: Fixture): string {
  return brIn(f.other, [
    'create',
    'Which colour?',
    '-t',
    'question',
    '--parent',
    f.otherBead,
    '-l',
    ASK_LABEL,
    '-l',
    `sid:${OTHER}`,
    '--silent',
  ]);
}

const PRIVATE = 'was NOT written: this session is private';

describe('a command that runs in no Claude session', () => {
  test('is judged by its working directory: private there, public elsewhere', () => {
    const f = fixture(true);
    const base = {
      env: {...f.env, CLAUDE_CODE_SESSION_ID: undefined},
      sessionId: null,
      targetDb: join(f.other, '.beads', 'beads.db'),
      what: 'x',
    };
    const fromLife = crossStoreWrite({
      ...base,
      cwds: [f.life],
      ownDbs: [join(f.life, '.beads', 'beads.db')],
    });
    expect(fromLife.kind).toBe('skipped');
    expect(fromLife.kind === 'skipped' ? fromLife.reason : '').toContain(
      'x was NOT written: this command runs in no Claude session and counts as private',
    );
    expect(crossStoreWrite({...base, cwds: [f.other], ownDbs: []}).kind).toBe(
      'allowed',
    );
  });
});

describe('each cross-store write path', () => {
  for (const private_ of [true, false]) {
    const who = private_ ? 'a private session skips it' : 'a public one writes';

    test(`thread answer --relay on another repo's question: ${who}`, () => {
      const f = fixture(private_);
      const question = otherQuestion(f);
      const relayed = relayAnswer({
        ask: question,
        cwd: f.life,
        env: f.env,
        reason: 'answer: blue',
      });
      if (private_) {
        expect(relayed.kind).toBe('refused');
        expect('reason' in relayed ? relayed.reason : '').toContain(
          `the answer to ${question} ${PRIVATE}`,
        );
        expect(shown(f.other, question).status).toBe('open');
      } else {
        expect(relayed.kind).toBe('relayed');
        expect(shown(f.other, question).status).toBe('closed');
      }
    });

    test(`thread answer --ask on another repo's question: ${who}`, async () => {
      const f = fixture(private_);
      const question = otherQuestion(f);
      const answered = await answerSessionQuestions({
        ask: question,
        cwd: f.life,
        env: f.env,
        selector: null,
        sessionId: null,
        text: 'blue',
      });
      if (private_) {
        expect(answered.kind).toBe('failed');
        expect('reason' in answered ? answered.reason : '').toContain(
          `the answer to ${question} ${PRIVATE}`,
        );
        expect(shown(f.other, question).status).toBe('open');
      } else {
        expect(answered.kind).toBe('answeredOne');
        expect(shown(f.other, question).status).toBe('closed');
      }
    });

    test(`the thread answer walk over another repo's session: ${who}`, async () => {
      const f = fixture(private_);
      const question = otherQuestion(f);
      const printed: string[] = [];
      const walked = await answerSessionQuestions({
        ask: null,
        cwd: f.life,
        env: f.env,
        selector: f.otherBead,
        sessionId: null,
        terminal: {
          print: (text) => printed.push(text),
          readLine: () => Promise.resolve('blue'),
        },
        text: null,
      });
      expect(walked.kind).toBe('walked');
      if (walked.kind !== 'walked') return;
      if (private_) {
        expect(walked.result.answered).toEqual([]);
        expect(walked.result.failures.join('\n')).toContain(
          `the answer to ${question} ${PRIVATE}`,
        );
        expect(printed.join('\n')).toContain(PRIVATE);
        expect(shown(f.other, question).status).toBe('open');
      } else {
        expect(walked.result.answered).toEqual([question]);
        expect(shown(f.other, question).status).toBe('closed');
      }
    });

    test(`thread item archive of another repo's question: ${who}`, () => {
      const f = fixture(private_);
      const question = otherQuestion(f);
      const archived = itemArchive({
        by: 'test',
        confirmBlocking: true,
        cwd: f.life,
        dryRun: false,
        env: f.env,
        id: question,
        op: 'archive',
      });
      if (private_) {
        expect(archived.exitCode).toBe(1);
        expect(archived.json.written).toBe(false);
        expect(archived.lines.join('\n')).toContain(
          `the archive of ${question} ${PRIVATE}`,
        );
        expect(shown(f.other, question).status).toBe('open');
      } else {
        expect(archived.exitCode).toBe(0);
        expect(shown(f.other, question).status).toBe('closed');
      }
    });

    test(`thread label add on another repo's question (home-base-5igc3.97.4 F8): ${who}`, () => {
      const f = fixture(private_);
      const question = otherQuestion(f);
      const labelled = labelQuestion({
        cwd: f.life,
        dryRun: false,
        env: f.env,
        label: 'urgent',
        op: 'add',
        question,
      });
      if (private_) {
        expect(labelled.exitCode).toBe(1);
        expect(labelled.json.written).toBe(false);
        expect(labelled.lines.join('\n')).toContain(
          `the label tag:urgent on ${question} ${PRIVATE}`,
        );
        expect(shown(f.other, question).labels).not.toContain('tag:urgent');
      } else {
        expect(labelled.exitCode).toBe(0);
        expect(labelled.json.written).toBe(true);
        expect(shown(f.other, question).labels).toContain('tag:urgent');
      }
    });

    test(`thread chain priority on another repo's chain (home-base-5igc3.97.4 F8): ${who}`, () => {
      const f = fixture(private_);
      const set = setChainPriority({
        bead: f.otherBead,
        cwd: f.life,
        dryRun: false,
        env: f.env,
        priority: '1',
      });
      if (private_) {
        expect(set.exitCode).toBe(1);
        expect(set.json.written).toBe(false);
        expect(set.json.reason).toContain(
          `the chain priority on ${f.otherBead} ${PRIVATE}`,
        );
        expect(shown(f.other, f.otherBead).labels).not.toContain(
          'chain-priority:1',
        );
      } else {
        expect(set.exitCode).toBe(0);
        expect(set.json.written).toBe(true);
        expect(shown(f.other, f.otherBead).labels).toContain(
          'chain-priority:1',
        );
      }
    });

    test(`a handoff pickup of a predecessor in another repo: ${who}`, async () => {
      const f = fixture(private_);
      const picked = await pickUpHandoff(
        {
          cwd: f.life,
          env: f.env,
          predecessorBeadId: f.otherBead,
          successor: {
            beadId: f.ownBead,
            db: join(f.life, '.beads', 'beads.db'),
            sessionId: SESSION,
          },
        },
        {syncNames: () => Promise.resolve(null)},
      );
      const link = `${CONTINUED_BY_LABEL_PREFIX}${f.ownBead}`;
      if (private_) {
        expect(picked.kind).toBe('failed');
        expect(picked.kind === 'failed' ? picked.step : '').toBe('cross-store');
        expect(picked.kind === 'failed' ? picked.reason : '').toContain(
          `the pickup of ${f.otherBead} ${PRIVATE}`,
        );
        expect(shown(f.other, f.otherBead).labels).not.toContain(link);
      } else {
        expect(picked.kind).toBe('picked-up');
        expect(shown(f.other, f.otherBead).labels).toContain(link);
      }
    });

    test(`a question id given in another repo's store: ${who}`, () => {
      const f = fixture(private_);
      const question = otherQuestion(f);
      const ids = assignMissingQuestionIds({
        beadsDir: join(f.life, '.beads'),
        env: f.env,
        questions: [
          {
            beadsDir: join(f.other, '.beads'),
            createdAt: null,
            id: question,
            labels: [],
            priority: 2,
          },
        ],
        writer: {cwd: f.life, sessionId: SESSION},
      });
      const qid = shown(f.other, question).labels.filter((l) =>
        l.startsWith('qid:'),
      );
      if (private_) {
        expect(ids.assigned).toEqual([]);
        expect(ids.problems.join('\n')).toContain(`its id label ${PRIVATE}`);
        expect(qid).toEqual([]);
      } else {
        expect(ids.assigned.length).toBe(1);
        expect(qid.length).toBe(1);
      }
    });

    test(`thread done on a session in another repo: ${who}`, async () => {
      const f = fixture(private_);
      const marked = await closeSession('done', {
        cwd: f.life,
        env: f.env,
        reason: null,
        selector: f.otherBead,
        sessionId: null,
      });
      if (private_) {
        expect(marked.kind).toBe('failed');
        expect('reason' in marked ? marked.reason : '').toContain(
          `nothing was closed — the done mark on ${f.otherBead} ${PRIVATE}`,
        );
        expect(shown(f.other, f.otherBead).status).not.toBe('closed');
      } else {
        expect(shown(f.other, f.otherBead).status).toBe('closed');
      }
    });

    test(`thread done on a session whose earlier chain member is in another repo (home-base-5igc3.97.4 F9): ${who}`, async () => {
      const f = fixture(private_);
      // SESSION (in life) continues OTHER (in other); OTHER filed an fyi there.
      brIn(f.life, [
        'update',
        f.ownBead,
        '--add-label',
        `${CONTINUES_LABEL_PREFIX}${f.otherBead}`,
      ]);
      const record = brIn(f.other, [
        'create',
        'An fyi of the earlier session',
        '-t',
        'task',
        '-l',
        'fyi',
        '-l',
        `sid:${OTHER}`,
        '--silent',
      ]);
      const marked = await closeSession('done', {
        cwd: f.life,
        env: f.env,
        reason: null,
        selector: f.ownBead,
        sessionId: null,
      });
      if (marked.kind !== 'closed') throw new Error(JSON.stringify(marked));
      // The marked session's own bead is in its own store: closed either way.
      expect(shown(f.life, f.ownBead).status).toBe('closed');
      const closedIds = marked.closed.map((entry) => entry.id);
      if (private_) {
        expect(marked.failures.join('\n')).toContain(
          `${record} was NOT changed: the done mark ${PRIVATE}`,
        );
        expect(closedIds).not.toContain(record);
        expect(shown(f.other, record).status).toBe('open');
      } else {
        expect(marked.failures).toEqual([]);
        expect(closedIds).toContain(record);
        expect(shown(f.other, record).status).toBe('closed');
      }
    });

    /** OTHER's overarching request, and SESSION continuing OTHER. */
    async function chainWithOverarching(f: Fixture): Promise<string> {
      const filed = await fileRequest({
        bead: null,
        cwd: f.other,
        doneWhen: null,
        env: {...f.env, CLAUDE_CODE_SESSION_ID: OTHER},
        here: false,
        overarching: true,
        sessionId: OTHER,
        title: 'The whole work',
      });
      if (filed.kind !== 'filed') throw new Error(JSON.stringify(filed));
      brIn(f.life, [
        'update',
        f.ownBead,
        '--add-label',
        `${CONTINUES_LABEL_PREFIX}${f.otherBead}`,
      ]);
      return filed.id;
    }

    test(`thread title, the overarching request in another repo: ${who}`, async () => {
      const f = fixture(private_);
      const request = await chainWithOverarching(f);
      const renamed = await renameSession({
        cwd: f.life,
        env: f.env,
        sessionId: SESSION,
        title: 'A new name',
      });
      if (private_) {
        expect(renamed.kind).toBe('failed');
        expect('reason' in renamed ? renamed.reason : '').toContain(
          `the title is unchanged: the title of the overarching request ${request} ${PRIVATE}`,
        );
        expect(shown(f.other, request).title).toBe('The whole work');
      } else {
        expect(renamed.kind).toBe('renamed');
        expect(shown(f.other, request).title).toBe('A new name');
      }
    });

    test(`a new overarching request unmarks one in another repo: ${who}`, async () => {
      const f = fixture(private_);
      const request = await chainWithOverarching(f);
      const filed = await fileRequest({
        bead: null,
        cwd: f.life,
        doneWhen: null,
        env: f.env,
        here: false,
        overarching: true,
        sessionId: SESSION,
        title: 'The newer whole',
      });
      expect(filed.kind).toBe('filed');
      if (private_) {
        expect(JSON.stringify(filed)).toContain(
          `${request} is still marked overarching: the unmarking of ${request} ${PRIVATE}`,
        );
        expect(shown(f.other, request).labels).toContain(OVERARCHING_LABEL);
      } else {
        expect(shown(f.other, request).labels).not.toContain(OVERARCHING_LABEL);
      }
    });
  }
});
