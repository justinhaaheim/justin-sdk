/**
 * `thread item archive|unarchive` on Justin's light records (home-base-qzftf.6.4,
 * AR-1 to AR-5): an fyi or a reply that `thread fyi` / `thread reply` filed
 * (records.ts) is archived and unarchived exactly as a question is, and
 * `thread label` and `thread answer` still refuse one.
 *
 * The fixtures are those of thread-question-label-archive.test.ts: two
 * throwaway repos with real br databases sharing one threads state dir. The
 * records are filed in `other` by the real `fileRecord`; the caller's env is
 * the home repo's, so every lookup crosses repos. Every bead carries the
 * test-data marker in its title and body. No test touches a real database.
 */

import type {RecordKind} from '../src/thread/records';

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'fs';
import {basename, join, resolve} from 'path';

import {runBr} from '../src/beads/br';
import {fileAsk} from '../src/thread/ask';
import {
  ARCHIVED_LABEL,
  FYI_LABEL,
  RECORD_BEAD_TYPE,
  REPLY_LABEL,
} from '../src/thread/ask-format';
import {archivedReason, itemArchive} from '../src/thread/item-archive';
import {labelQuestion} from '../src/thread/question-label';
import {fileRecord, RECORD_PRIORITY} from '../src/thread/records';
import {answerSessionQuestions} from '../src/thread/session-answer';
import {ensureSessionBead} from '../src/thread/session-bead';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox, type Sandbox} from './sandbox';

const MARKER = '[TEST_DATA_DELETABLE c91654d0-6682-4331-873e-00edb7a4db63 ]';
const HOME_SESSION = '9e000021-aaaa-4bbb-8ccc-0123456789ab';
const OTHER_SESSION = '9e000022-aaaa-4bbb-8ccc-0123456789ab';
const SLOW = 60_000;
const CLI = resolve(import.meta.dirname, '../src/cli.ts');

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

type Env = Record<string, string | undefined>;
interface Session {
  env: Env;
  repo: string;
}
interface World {
  home: Session;
  other: Session;
}

function envFor(sb: Sandbox, sessionId: string): Env {
  return {
    CHORES_STATE_DIR: join(sb.path, 'chores-state'),
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: sessionId,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    VITALS_STATE_DIR: join(sb.path, 'vitals-state'),
    XDG_CONFIG_HOME: join(sb.path, 'xdg'),
  };
}

function repoWithSession(
  sb: Sandbox,
  name: string,
  prefix: string,
  sessionId: string,
  minute: number,
): Session {
  const repo = initRepo(sb, name, {'README.md': `# ${name}\n`});
  const init = runBr(repo, ['init', '--prefix', prefix, '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const env = envFor(sb, sessionId);
  const at = new Date(Date.UTC(2030, 0, 1, 9, minute));
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: at.toISOString(), text: `Session ${name} ${MARKER}`},
    now: at,
    sessionId,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  return {env, repo};
}

function world(): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  mkdirSync(join(sb.path, 'xdg', 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(sb.path, 'xdg', 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {thread: {enabled: true, sessionBeads: true}},
    }),
  );
  return {
    home: repoWithSession(sb, 'home-repo', 'hm', HOME_SESSION, 0),
    other: repoWithSession(sb, 'other-repo', 'ob', OTHER_SESSION, 5),
  };
}

/** One record filed in `session` by the real `thread fyi` / `thread reply`. */
async function record(
  session: Session,
  kind: RecordKind,
  text: string,
): Promise<string> {
  const outcome = await fileRecord({
    answer: kind === 'reply' ? `The answer to ${text} ${MARKER}` : null,
    context: kind === 'fyi' ? [`Detail for ${text} ${MARKER}`] : [],
    cwd: session.repo,
    env: session.env,
    kind,
    sessionId: null,
    text: `${text} ${MARKER}`,
    to: null,
  });
  if (outcome.kind !== 'filed') throw new Error(`record: ${outcome.kind}`);
  return outcome.id;
}

async function question(session: Session, title: string): Promise<string> {
  const outcome = await fileAsk({
    approve: false,
    context: [`Context for ${title} ${MARKER}`],
    cwd: session.repo,
    default: 'I go on.',
    do: false,
    env: session.env,
    header: null,
    options: [],
    priority: '2',
    question: `${title} ${MARKER}`,
    recommend: null,
    sessionId: null,
    to: null,
  });
  if (outcome.kind !== 'filed') throw new Error(`ask: ${outcome.kind}`);
  return outcome.id;
}

/** A bead of `type` with no record label, filed straight with br. */
function plainBead(repo: string, type: string, title: string): string {
  const created = runBr(repo, [
    'create',
    `--title=${title} ${MARKER}`,
    `--type=${type}`,
    `--description=${MARKER}`,
    '--silent',
  ]);
  if (!created.ok) throw new Error(`br create failed: ${created.stderr}`);
  return created.stdout.trim().split('\n').pop()?.trim() ?? '';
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
  return Array.isArray(labels) ? labels.map(String).sort() : [];
}

/** The bead as br shows it, and the export's bytes. */
function snapshot(repo: string, id: string): {export: string; show: string} {
  const shown = runBr(repo, ['show', id, '--json']);
  if (!shown.ok) throw new Error(`br show ${id} failed`);
  return {
    export: readFileSync(join(repo, '.beads', 'issues.jsonl'), 'utf8'),
    show: shown.stdout,
  };
}

/** The br subcommand of one Bun.spawnSync call, or null when it is not br. */
function brSubcommand(args: readonly unknown[]): null | string {
  const first = args[0];
  const cmd: unknown =
    first != null && typeof first === 'object' && !Array.isArray(first)
      ? (first as {cmd?: unknown}).cmd
      : first;
  if (!Array.isArray(cmd)) return null;
  const argv = cmd.map(String);
  if (basename(argv[0] ?? '') !== 'br') return null;
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--db') index += 1;
    else if (!arg.startsWith('-')) return arg;
  }
  return '(no subcommand)';
}

/** Every br subcommand this process runs during `run`. */
function brCallsDuring<T>(run: () => T): {result: T; subcommands: string[]} {
  const spy = spyOn(Bun, 'spawnSync');
  try {
    const result = run();
    const subcommands = spy.mock.calls
      .map((call) => brSubcommand(call as readonly unknown[]))
      .filter((name): name is string => name != null);
    return {result, subcommands};
  } finally {
    spy.mockRestore();
  }
}

const READS = new Set(['show', 'sync']);
function writesIn(subcommands: readonly string[]): string[] {
  return subcommands.filter((name) => !READS.has(name));
}

function item(
  w: World,
  id: string,
  op: 'archive' | 'unarchive',
  dryRun = false,
) {
  return itemArchive({
    by: 'Justin',
    confirmBlocking: false,
    dryRun,
    env: w.home.env,
    id,
    op,
  });
}

function cli(w: World, args: string[]) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries({...process.env, ...w.home.env})) {
    if (value != null) env[key] = value;
  }
  return spawnSync('bun', [CLI, 'thread', ...args], {
    cwd: w.home.repo,
    encoding: 'utf8',
    env,
  });
}

// ---------------------------------------------------------------------------

describe('thread item archive|unarchive: records (home-base-qzftf.6.4)', () => {
  test(
    'an fyi and a reply record in another repo: archive writes the archived label and the close reason with no --confirm-blocking; again is refused; unarchive reopens it and removes the label; again is refused',
    async () => {
      const w = world();
      const cases = [
        {
          id: await record(w.other, 'fyi', 'The nightly sync moved to 3am'),
          kindLabel: FYI_LABEL,
          shown: 'fyi',
        },
        {
          id: await record(w.other, 'reply', 'Why did the backup fail?'),
          kindLabel: REPLY_LABEL,
          shown: 'answer',
        },
      ] as const;
      for (const {id, kindLabel, shown} of cases) {
        // What the record is: a docs bead at P4 carrying fyi or reply.
        expect(show(w.other.repo, id)).toMatchObject({
          issue_type: RECORD_BEAD_TYPE,
          priority: RECORD_PRIORITY,
          status: 'open',
        });
        expect(labelsOf(w.other.repo, id)).toContain(kindLabel);

        const archived = item(w, id, 'archive');
        expect(archived.json).toMatchObject({
          closeReason: archivedReason('Justin'),
          questionBead: id,
          reason: null,
          refused: false,
          repo: 'other-repo',
          shownId: null,
          written: true,
        });
        expect(archived.exitCode).toBe(0);
        expect(archived.lines[0]).toBe(
          `✓ ${id} archived at its source: closed`,
        );
        expect(archived.lines[1]).toStartWith(
          `  Record:       ${id} (${shown}) `,
        );
        expect(show(w.other.repo, id)).toMatchObject({
          close_reason: archivedReason('Justin'),
          status: 'closed',
        });
        expect(labelsOf(w.other.repo, id)).toContain(ARCHIVED_LABEL);
        expect(labelsOf(w.other.repo, id)).toContain(kindLabel);
        expect(archived.json.labels).toEqual(labelsOf(w.other.repo, id));

        const again = item(w, id, 'archive');
        expect(again.exitCode).toBe(1);
        expect(again.json.reason).toContain(
          `is already closed at its source (${archivedReason('Justin')})`,
        );

        const back = item(w, id, 'unarchive');
        expect(back.exitCode).toBe(0);
        expect(back.json).toMatchObject({
          closeReason: null,
          questionBead: id,
          shownId: null,
          written: true,
        });
        expect(show(w.other.repo, id).status).toBe('open');
        expect(labelsOf(w.other.repo, id)).not.toContain(ARCHIVED_LABEL);
        expect(labelsOf(w.other.repo, id)).toContain(kindLabel);
        expect(back.json.labels).toEqual(labelsOf(w.other.repo, id));

        const twice = item(w, id, 'unarchive');
        expect(twice.exitCode).toBe(1);
        expect(twice.json.reason).toContain('nothing to unarchive');
      }
    },
    SLOW,
  );

  test(
    '--dry-run of archive and of unarchive on a record: only br reads, nothing changes, the bead shown as Record:; control: the real runs write',
    async () => {
      const w = world();
      const id = await record(w.other, 'reply', 'Is the printer fixed?');
      const before = snapshot(w.other.repo, id);
      const dry = brCallsDuring(() => item(w, id, 'archive', true));
      expect(dry.result.exitCode).toBe(0);
      expect(dry.result.json).toMatchObject({
        closeReason: archivedReason('Justin'),
        questionBead: id,
        refused: false,
        shownId: null,
        written: false,
      });
      expect(dry.result.lines[0]).toBe(
        'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
      );
      expect(dry.result.lines[1]).toStartWith(
        `  Record:       ${id} (answer) `,
      );
      expect(dry.result.lines.some((line) => line.includes('Question:'))).toBe(
        false,
      );
      expect(dry.subcommands.length).toBeGreaterThan(0);
      expect(writesIn(dry.subcommands)).toEqual([]);
      expect(snapshot(w.other.repo, id)).toEqual(before);

      const real = brCallsDuring(() => item(w, id, 'archive'));
      expect(real.result.json.written).toBe(true);
      expect(real.subcommands).toContain('update');
      expect(real.subcommands).toContain('close');
      const closed = snapshot(w.other.repo, id);

      const dryBack = brCallsDuring(() => item(w, id, 'unarchive', true));
      expect(dryBack.result.exitCode).toBe(0);
      expect(dryBack.result.json.written).toBe(false);
      expect(dryBack.result.lines[1]).toStartWith(
        `  Record:       ${id} (answer) `,
      );
      expect(writesIn(dryBack.subcommands)).toEqual([]);
      expect(snapshot(w.other.repo, id)).toEqual(closed);

      const back = brCallsDuring(() => item(w, id, 'unarchive'));
      expect(back.result.json.written).toBe(true);
      expect(back.subcommands).toContain('reopen');
    },
    SLOW,
  );

  test(
    'refused with a reason naming what it is, nothing written: a docs bead with neither label, a task, an epic',
    () => {
      const w = world();
      const docs = plainBead(w.other.repo, RECORD_BEAD_TYPE, 'A plain note');
      const task = plainBead(w.other.repo, 'task', 'A task');
      const epic = plainBead(w.other.repo, 'epic', 'An epic');
      for (const id of [docs, task, epic]) expect(id).toStartWith('ob-');
      for (const [id, words] of [
        [
          docs,
          `${docs} is a docs bead without the label fyi or reply, so it is neither a question nor a record (an FYI or an answer)`,
        ],
        [
          task,
          `${task} is a task, neither a question nor a record (an FYI or an answer)`,
        ],
        [
          epic,
          `${epic} is a epic, neither a question nor a record (an FYI or an answer)`,
        ],
      ] as const) {
        const before = snapshot(w.other.repo, id);
        for (const op of ['archive', 'unarchive'] as const) {
          for (const dryRun of [false, true]) {
            const refused = item(w, id, op, dryRun);
            expect(refused.json).toMatchObject({
              questionBead: id,
              refused: true,
              written: false,
            });
            expect(refused.json.reason).toBe(`${words}. Nothing was written.`);
            expect(refused.exitCode).toBe(1);
          }
        }
        expect(snapshot(w.other.repo, id)).toEqual(before);
      }
    },
    SLOW,
  );

  test(
    'thread label and thread answer (one-shot, and --relay) still refuse a record, and write nothing; control: the same calls on a question write',
    async () => {
      const w = world();
      for (const kind of ['fyi', 'reply'] as const) {
        const id = await record(w.other, kind, `A ${kind} to leave alone`);
        const before = snapshot(w.other.repo, id);
        const notQuestion = `${id} is a docs, not a question`;

        const labelled = labelQuestion({
          dryRun: false,
          env: w.home.env,
          label: '📋',
          op: 'add',
          question: id,
        });
        expect(labelled.json.reason).toBe(
          `${notQuestion}. Nothing was written.`,
        );
        expect(labelled.exitCode).toBe(1);

        const relayed = await answerSessionQuestions({
          ask: id,
          cwd: w.home.repo,
          env: w.home.env,
          relay: true,
          selector: null,
          sessionId: null,
          text: 'yes',
        });
        expect(relayed).toMatchObject({kind: 'failed'});
        expect(
          relayed.kind === 'failed' ? relayed.reason : relayed.kind,
        ).toContain(notQuestion);

        const oneShot = await answerSessionQuestions({
          ask: id,
          cwd: w.other.repo,
          env: w.other.env,
          selector: null,
          sessionId: null,
          text: 'yes',
        });
        expect(oneShot).toEqual({kind: 'failed', reason: notQuestion});

        expect(snapshot(w.other.repo, id)).toEqual(before);
      }

      // Control: the same three calls do write on a question, so the
      // refusals above are the record rule and not a broken fixture.
      const q1 = await question(w.other, 'Keep the old router?');
      expect(
        labelQuestion({
          dryRun: false,
          env: w.home.env,
          label: '📋',
          op: 'add',
          question: q1,
        }).json.written,
      ).toBe(true);
      expect(
        await answerSessionQuestions({
          ask: q1,
          cwd: w.home.repo,
          env: w.home.env,
          relay: true,
          selector: null,
          sessionId: null,
          text: 'yes',
        }),
      ).toMatchObject({id: q1, kind: 'relayed'});
      const q2 = await question(w.other, 'Sell the spare monitor?');
      expect(
        await answerSessionQuestions({
          ask: q2,
          cwd: w.other.repo,
          env: w.other.env,
          selector: null,
          sessionId: null,
          text: 'yes',
        }),
      ).toMatchObject({id: q2, kind: 'answeredOne'});
    },
    SLOW,
  );

  test(
    'the CLI: --json on a record prints the same keys, questionBead the record and shownId null; thread item --help says it takes a question or a record',
    async () => {
      const w = world();
      const id = await record(w.other, 'fyi', 'The gate code changed');
      const run = cli(w, ['item', 'archive', id, '--json']);
      expect(run.stderr).toBe('');
      expect(run.status).toBe(0);
      const json = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(Object.keys(json).sort()).toEqual(
        [
          'closeReason',
          'database',
          'labels',
          'questionBead',
          'reason',
          'refused',
          'repo',
          'shownId',
          'title',
          'written',
        ].sort(),
      );
      expect(json).toMatchObject({
        closeReason: archivedReason('Justin'),
        questionBead: id,
        shownId: null,
        written: true,
      });
      const help = cli(w, ['item', '--help']);
      expect(help.status).toBe(0);
      const words = help.stdout.replaceAll(/\s+/g, ' ');
      expect(words).toContain('Archive a question or a record at its source');
      expect(words).toContain('or a record’s bead id');
    },
    SLOW,
  );
});
