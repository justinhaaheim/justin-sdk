/**
 * `thread label add|remove` (question-label.ts) and `thread item
 * archive|unarchive` (item-archive.ts), home-base-qzftf.4.
 *
 * The fixtures are two throwaway repos with real br databases sharing one
 * threads state dir, so the sessions index knows both, as the relay tests
 * build them (thread-question-relay.test.ts). The caller's env is the home
 * repo's; the questions live in `other`, a second repo with its own br. Every
 * bead carries the test-data marker in its title and body.
 *
 * Every refusal checks the source afterwards, not only the message; every dry
 * run records each br call this process makes and allows reads only, with a
 * control that the recorder does see a write.
 */

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'fs';
import {basename, join, resolve} from 'path';

import {runBr} from '../src/beads/br';
import {fileAsk} from '../src/thread/ask';
import {ARCHIVED_LABEL, ARCHIVED_PREFIX} from '../src/thread/ask-format';
import {archivedReason, itemArchive} from '../src/thread/item-archive';
import {listPositionRefusal} from '../src/thread/question-ids';
import {labelQuestion} from '../src/thread/question-label';
import {ensureSessionBead} from '../src/thread/session-bead';
import {
  decodeQuestionLabel,
  encodeQuestionLabel,
} from '../src/thread/session-flags';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox, type Sandbox} from './sandbox';

const MARKER = '[TEST_DATA_DELETABLE 792d7cd0-cee4-47d9-9078-397da04d2fc8 ]';
const HOME_SESSION = '9e000011-aaaa-4bbb-8ccc-0123456789ab';
const OTHER_SESSION = '9e000012-aaaa-4bbb-8ccc-0123456789ab';
const SLOW = 60_000;
const CLI = resolve(import.meta.dirname, '../src/cli.ts');
const CLIPBOARD = 'mark:1f4cb';
/** home-base-qzftf.9 L2: 46 letters and digits make `tag:` plus 46, br's 50. */
const LONGEST = 'a'.repeat(23) + '0123456789'.repeat(2) + 'xyz';
/** One character more: 51 characters stored, refused (L3). */
const TOO_LONG = `${LONGEST}b`;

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

async function ask(
  session: Session,
  priority: string,
  title: string,
): Promise<{id: string; shortId: null | string}> {
  const outcome = await fileAsk({
    approve: false,
    context: [`Context for ${title} ${MARKER}`],
    cwd: session.repo,
    default: priority === '0' ? null : 'I go on.',
    do: false,
    env: session.env,
    header: null,
    options: [],
    priority,
    question: `${title} ${MARKER}`,
    recommend: null,
    sessionId: null,
    to: null,
  });
  if (outcome.kind !== 'filed') throw new Error(`ask: ${outcome.kind}`);
  return {id: outcome.id, shortId: outcome.shortId};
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

function brIn(repo: string, args: string[]): void {
  const out = runBr(repo, args);
  if (!out.ok) throw new Error(`br ${args.join(' ')} failed: ${out.stderr}`);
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

/** Every br subcommand this process runs during `run` (as the relay tests record them). */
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

function label(
  w: World,
  question: string,
  op: 'add' | 'remove',
  dryRun = false,
) {
  return labelQuestion({dryRun, env: w.home.env, label: '📋', op, question});
}

function item(
  w: World,
  id: string,
  op: 'archive' | 'unarchive',
  extra: {confirmBlocking?: boolean; dryRun?: boolean} = {},
) {
  return itemArchive({
    by: 'Justin',
    confirmBlocking: extra.confirmBlocking ?? false,
    dryRun: extra.dryRun ?? false,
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

describe('thread label', () => {
  test(
    'adds 📋 as mark:1f4cb to a question in another repo, by Q id and by bead id; again is a no-op that writes nothing; remove; remove again is a no-op',
    async () => {
      const w = world();
      const {id, shortId} = await ask(w.other, '2', 'Drop the nightly sync?');
      {
        expect(shortId).not.toBeNull();
        const added = label(w, shortId ?? '', 'add');
        expect(added.exitCode).toBe(0);
        expect(added.json).toMatchObject({
          database: join(w.other.repo, '.beads', 'beads.db'),
          label: CLIPBOARD,
          questionBead: id,
          reason: null,
          refused: false,
          repo: 'other-repo',
          shownId: shortId,
          written: true,
        });
        expect(added.json.labels).toContain(CLIPBOARD);
        expect(labelsOf(w.other.repo, id)).toContain(CLIPBOARD);
        expect(added.json.labels).toEqual(labelsOf(w.other.repo, id));

        // 📋️ (with U+FE0F) is the same label: already there, nothing written.
        const again = brCallsDuring(() =>
          labelQuestion({
            dryRun: false,
            env: w.home.env,
            label: '📋️',
            op: 'add',
            question: id,
          }),
        );
        expect(again.result.exitCode).toBe(0);
        expect(again.result.json.written).toBe(false);
        expect(again.result.json.refused).toBe(false);
        expect(again.result.json.reason).toContain('already carries');
        expect(writesIn(again.subcommands)).toEqual([]);

        const removed = label(w, id, 'remove');
        expect(removed.json.written).toBe(true);
        expect(labelsOf(w.other.repo, id)).not.toContain(CLIPBOARD);

        const twice = brCallsDuring(() => label(w, id, 'remove'));
        expect(twice.result.exitCode).toBe(0);
        expect(twice.result.json.written).toBe(false);
        expect(twice.result.json.reason).toContain('does not carry');
        expect(writesIn(twice.subcommands)).toEqual([]);
      }
    },
    SLOW,
  );

  test(
    '--dry-run: only br reads, the bead and its export byte for byte unchanged; control: the real run makes an update',
    async () => {
      const w = world();
      const {id} = await ask(w.other, '3', 'Rename the radio presets?');
      const before = snapshot(w.other.repo, id);
      const dry = brCallsDuring(() => label(w, id, 'add', true));
      expect(dry.result.exitCode).toBe(0);
      expect(dry.result.json).toMatchObject({
        label: CLIPBOARD,
        refused: false,
        written: false,
      });
      expect(dry.result.json.labels).not.toContain(CLIPBOARD);
      expect(dry.result.lines[0]).toBe(
        'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
      );
      expect(dry.subcommands.length).toBeGreaterThan(0);
      expect(writesIn(dry.subcommands)).toEqual([]);
      expect(snapshot(w.other.repo, id)).toEqual(before);

      const real = brCallsDuring(() => label(w, id, 'add'));
      expect(real.result.json.written).toBe(true);
      expect(real.subcommands).toContain('update');
    },
    SLOW,
  );

  test(
    'refusals write nothing: a label too long for br (exit 2), Q99, a bead that is not a question, an id no repo holds',
    async () => {
      const w = world();
      const {id} = await ask(w.other, '2', 'Keep the ledger export?');
      const created = runBr(w.other.repo, [
        'create',
        `--title=A task, not a question ${MARKER}`,
        '--type=task',
        `--description=${MARKER}`,
        '--silent',
      ]);
      const task = created.stdout.trim().split('\n').pop()?.trim() ?? '';
      expect(task).toStartWith('ob-');
      const before = snapshot(w.other.repo, id);

      // home-base-qzftf.9: a text label is stored now; one whose stored form
      // is past br's 50 characters is the usage refusal (L3).
      const words = labelQuestion({
        dryRun: false,
        env: w.home.env,
        label: TOO_LONG,
        op: 'add',
        question: id,
      });
      expect(words.exitCode).toBe(2);
      expect(words.json).toMatchObject({
        label: null,
        refused: true,
        written: false,
      });
      expect(words.json.reason).toContain('which is 51 characters');
      expect(words.json.reason).toContain('br takes at most 50');

      const list = label(w, 'Q99', 'add');
      expect(list.exitCode).toBe(1);
      expect(list.json.reason).toContain(listPositionRefusal('Q99'));

      const notQuestion = label(w, task, 'add');
      expect(notQuestion.exitCode).toBe(1);
      expect(notQuestion.json.reason).toContain('is a task, not a question');
      expect(labelsOf(w.other.repo, task)).not.toContain(CLIPBOARD);

      const nowhere = label(w, 'zz-nope.1', 'add');
      expect(nowhere.exitCode).toBe(1);
      expect(nowhere.json.refused).toBe(true);
      expect(nowhere.json.questionBead).toBe('zz-nope.1');
      expect(nowhere.json.database).toBeNull();

      expect(snapshot(w.other.repo, id)).toEqual(before);
    },
    SLOW,
  );

  test(
    'the CLI: --json prints one object and nothing else; --help names the command',
    async () => {
      const w = world();
      const {id} = await ask(w.other, '2', 'Switch the garden timer?');
      const run = cli(w, ['label', 'add', id, '📋', '--json']);
      expect(run.status).toBe(0);
      const json = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(Object.keys(json).sort()).toEqual(
        [
          'database',
          'label',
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
      expect(json.written).toBe(true);
      // home-base-qzftf.15: `thread --help` lists commands in a column whose
      // width follows the wrap, and the wrap follows the checkout's path, so
      // the full usage there is split by description text in the main
      // checkout. Collapsing whitespace does not undo that. The listing is
      // checked on a prefix that fits the narrowest column, and the full
      // usage on the command's own help, whose first line is not wrapped.
      const help = cli(w, ['--help']);
      expect(help.stdout.replaceAll(/\s+/g, ' ')).toContain(
        'thread label <op>',
      );
      const own = cli(w, ['label', '--help']);
      expect(own.status).toBe(0);
      expect(own.stdout.replaceAll(/\s+/g, ' ')).toContain(
        'thread label <op> <question> <label>',
      );
    },
    SLOW,
  );
});

// ---------------------------------------------------------------------------
// home-base-qzftf.9: text labels, as `tag:<text>` (L1 to L4)
//
// NEGATIVE CONTROLS, run 2026-12-02 (each failed here, then was reverted):
// C1 one emoji sent down the text path failed "one emoji is stored exactly
// as before" (tag:_1f4cb_ for mark:1f4cb). C2 `_` left unescaped failed the
// round trip (tag:a_b for tag:a_5f_b). C3 the length check removed failed
// three tests; in the real br run br itself refused the 51-character label
// (exit 1, not 2). C4 the decoder's re-encode check removed failed the
// undecodable table (tag:_1f4cb_ read as a label). C5 `thread label` back on
// encodeFlag failed the real-br text test (exit 2 for later).

describe('question labels: encodeQuestionLabel and decodeQuestionLabel', () => {
  test('one emoji is stored exactly as before: the labels of 📋 and ❤️‍🔥 are today’s strings', () => {
    // The strings `thread label` stored before home-base-qzftf.9 (encodeFlag),
    // typed out, so a change of the emoji path fails here (L1).
    expect(encodeQuestionLabel('📋')).toEqual({kind: 'ok', label: CLIPBOARD});
    expect(encodeQuestionLabel('📋️')).toEqual({
      kind: 'ok',
      label: CLIPBOARD,
    });
    expect(encodeQuestionLabel('❤️‍🔥')).toEqual({
      kind: 'ok',
      label: 'mark:2764-200d-1f525',
    });
    expect(encodeQuestionLabel('👨‍👩‍👧')).toEqual({
      kind: 'ok',
      label: 'mark:1f468-200d-1f469-200d-1f467',
    });
    expect(decodeQuestionLabel(CLIPBOARD)).toEqual({
      kind: 'label',
      label: CLIPBOARD,
      stored: 'mark',
      text: '📋',
    });
    // An emoji too long for a mark: label is still refused, not made a tag.
    expect(encodeQuestionLabel('👩🏽‍❤️‍💋‍👨🏿').kind).toBe('refused');
  });

  test('round trip: encode then decode gives the same text, and the label is br-shaped', () => {
    const table: [string, string][] = [
      ['later', 'tag:later'],
      ['spring planting', 'tag:spring_20_planting'],
      ['a_b', 'tag:a_5f_b'],
      ['📋 later', 'tag:_1f4cb__20_later'],
      ['Grüße', 'tag:Gr_fc__df_e'],
      ['日本', 'tag:_65e5__672c_'],
      ['Later-2', 'tag:Later-2'],
      ['⭐⭐', 'tag:_2b50__2b50_'],
      [LONGEST, `tag:${LONGEST}`],
    ];
    for (const [text, stored] of table) {
      expect({encoded: encodeQuestionLabel(text), text}).toEqual({
        encoded: {kind: 'ok', label: stored},
        text,
      });
      expect(stored).toMatch(/^[A-Za-z0-9_:-]+$/);
      expect(stored.length).toBeLessThanOrEqual(50);
      expect({read: decodeQuestionLabel(stored), text}).toEqual({
        read: {kind: 'label', label: stored, stored: 'tag', text},
        text,
      });
    }
    expect(`tag:${LONGEST}`).toHaveLength(50);
    // The text is triage's labelKey form: NFC, U+FE0F removed, case kept.
    expect(encodeQuestionLabel('café')).toEqual({
      kind: 'ok',
      label: 'tag:caf_e9_',
    });
    expect(encodeQuestionLabel('a\u{fe0f}b')).toEqual({
      kind: 'ok',
      label: 'tag:ab',
    });
  });

  test('refused, with nothing to write: one past br’s 50 characters (both numbers named), empty, two lines, outer spaces', () => {
    const long = encodeQuestionLabel(TOO_LONG);
    expect(long.kind).toBe('refused');
    if (long.kind === 'refused') {
      expect(long.reason).toContain('which is 51 characters');
      expect(long.reason).toContain('br takes at most 50');
    }
    // 21 characters, inside triage's 40, but each space is 4 stored: 55.
    expect(encodeQuestionLabel('a b c d e f g h i j').kind).toBe('ok');
    expect(encodeQuestionLabel('a b c d e f g h i j k').kind).toBe('refused');
    for (const text of ['', '   ', 'two\nlines', ' later', 'later ']) {
      expect({kind: encodeQuestionLabel(text).kind, text}).toEqual({
        kind: 'refused',
        text,
      });
    }
  });

  test('a tag: or mark: label that does not decode is undecodable, with why; any other label is not a question label', () => {
    for (const raw of [
      'tag:',
      'tag:a_5f',
      'tag:a_5F_b',
      'tag:_41_',
      'tag:_020_',
      'tag:_1f4cb_',
      'tag:a:b',
      'tag:_d800_',
      'tag:_20_later',
      'tag:a_fe0f_',
      'tag:_110000_',
      'tag:e_301_',
      'mark:zz',
      'mark:02b50',
    ]) {
      const read = decodeQuestionLabel(raw);
      expect({kind: read.kind, raw}).toEqual({kind: 'undecodable', raw});
      if (read.kind === 'undecodable') expect(read.reason).not.toBe('');
    }
    for (const other of ['archived', 'ask', 'sid:x', 'risky-default']) {
      expect(decodeQuestionLabel(other)).toEqual({kind: 'notALabel'});
    }
  });
});

describe('thread label with a text label (home-base-qzftf.9)', () => {
  test(
    'adds later and spring planting as tag: labels in a real br, by Q id and through the CLI; removes one; one too long writes nothing',
    async () => {
      const w = world();
      const {id, shortId} = await ask(w.other, '2', 'Plant the bulbs?');
      expect(shortId).not.toBeNull();

      const later = labelQuestion({
        dryRun: false,
        env: w.home.env,
        label: 'later',
        op: 'add',
        question: shortId ?? '',
      });
      expect(later.exitCode).toBe(0);
      expect(later.json).toMatchObject({
        label: 'tag:later',
        questionBead: id,
        refused: false,
        written: true,
      });
      expect(later.lines[0]).toBe('✓ Labelled later (tag:later) at its source');
      expect(labelsOf(w.other.repo, id)).toContain('tag:later');

      // The CLI takes the text as its positional argument.
      const run = cli(w, ['label', 'add', id, 'spring planting', '--json']);
      expect(run.status).toBe(0);
      const json = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(json.label).toBe('tag:spring_20_planting');
      expect(json.written).toBe(true);
      expect(labelsOf(w.other.repo, id)).toContain('tag:later');
      expect(labelsOf(w.other.repo, id)).toContain('tag:spring_20_planting');

      // A dry run of a text label: only reads, the bead unchanged.
      const before = snapshot(w.other.repo, id);
      const dry = brCallsDuring(() =>
        labelQuestion({
          dryRun: true,
          env: w.home.env,
          label: 'a_b',
          op: 'add',
          question: id,
        }),
      );
      expect(dry.result.json).toMatchObject({
        label: 'tag:a_5f_b',
        written: false,
      });
      expect(writesIn(dry.subcommands)).toEqual([]);
      expect(snapshot(w.other.repo, id)).toEqual(before);

      const removed = labelQuestion({
        dryRun: false,
        env: w.home.env,
        label: 'later',
        op: 'remove',
        question: id,
      });
      expect(removed.json.written).toBe(true);
      expect(labelsOf(w.other.repo, id)).not.toContain('tag:later');
      expect(labelsOf(w.other.repo, id)).toContain('tag:spring_20_planting');

      const kept = snapshot(w.other.repo, id);
      const long = brCallsDuring(() =>
        labelQuestion({
          dryRun: false,
          env: w.home.env,
          label: TOO_LONG,
          op: 'add',
          question: id,
        }),
      );
      expect(long.result.exitCode).toBe(2);
      expect(long.result.json.written).toBe(false);
      expect(long.subcommands).toEqual([]);
      expect(snapshot(w.other.repo, id)).toEqual(kept);
    },
    SLOW,
  );
});

describe('thread item archive|unarchive', () => {
  test(
    'archive closes a P2 in another repo as archived with the label; again is refused naming how; unarchive reopens it and takes the label off; again is refused',
    async () => {
      const w = world();
      const {id, shortId} = await ask(
        w.other,
        '2',
        'Move the backups to Sunday?',
      );
      const archived = item(w, shortId ?? '', 'archive');
      expect(archived.exitCode).toBe(0);
      expect(archived.json).toMatchObject({
        closeReason: archivedReason('Justin'),
        questionBead: id,
        refused: false,
        repo: 'other-repo',
        written: true,
      });
      expect(archivedReason('Justin')).toBe(
        `${ARCHIVED_PREFIX}by Justin; no answer was given`,
      );
      expect(show(w.other.repo, id)).toMatchObject({
        close_reason: archivedReason('Justin'),
        status: 'closed',
      });
      expect(labelsOf(w.other.repo, id)).toContain(ARCHIVED_LABEL);
      expect(archived.json.labels).toEqual(labelsOf(w.other.repo, id));

      const again = item(w, id, 'archive');
      expect(again.exitCode).toBe(1);
      expect(again.json.reason).toContain(
        `is already closed at its source (${archivedReason('Justin')})`,
      );

      const back = item(w, id, 'unarchive');
      expect(back.exitCode).toBe(0);
      expect(back.json).toMatchObject({closeReason: null, written: true});
      expect(show(w.other.repo, id).status).toBe('open');
      expect(labelsOf(w.other.repo, id)).not.toContain(ARCHIVED_LABEL);

      const twice = item(w, id, 'unarchive');
      expect(twice.exitCode).toBe(1);
      expect(twice.json.reason).toContain('nothing to unarchive');
    },
    SLOW,
  );

  test(
    'a P0, a P1 and a risky-default P2 are refused without --confirm-blocking, nothing written; with it they are archived',
    async () => {
      const w = world();
      const p0 = await ask(w.other, '0', 'Stop the deploy?');
      const p1 = await ask(w.other, '1', 'Pick the database?');
      const risky = await ask(w.other, '2', 'Delete the old exports?');
      brIn(w.other.repo, ['update', risky.id, '--add-label=risky-default']);
      for (const [q, words] of [
        [p0, 'a P0'],
        [p1, 'a P1'],
        [risky, 'labelled risky-default'],
      ] as const) {
        const before = snapshot(w.other.repo, q.id);
        const refused = item(w, q.id, 'archive');
        expect(refused.exitCode).toBe(1);
        expect(refused.json.reason).toContain(words);
        expect(refused.json.reason).toContain(
          'its session must not do what it asked, and it is not restarted because of it',
        );
        expect(refused.json.reason).toContain('--confirm-blocking');
        expect(snapshot(w.other.repo, q.id)).toEqual(before);
        const confirmed = item(w, q.id, 'archive', {confirmBlocking: true});
        expect(confirmed.json.written).toBe(true);
        expect(show(w.other.repo, q.id).status).toBe('closed');
      }
    },
    SLOW,
  );

  test(
    'an answered question: archive is refused and unarchive is refused; it stays closed with its answer',
    async () => {
      const w = world();
      const {id} = await ask(w.other, '2', 'Keep the weekly digest?');
      brIn(w.other.repo, ['close', id, '--reason=answer: yes, keep it']);
      const before = snapshot(w.other.repo, id);
      const archive = item(w, id, 'archive');
      expect(archive.exitCode).toBe(1);
      expect(archive.json.reason).toContain(
        'is already closed at its source (answer: yes, keep it)',
      );
      const unarchive = item(w, id, 'unarchive');
      expect(unarchive.exitCode).toBe(1);
      expect(unarchive.json.reason).toContain(
        'was closed another way (answer: yes, keep it), not archived, and this command never reopens it',
      );
      expect(show(w.other.repo, id)).toMatchObject({
        close_reason: 'answer: yes, keep it',
        status: 'closed',
      });
      expect(snapshot(w.other.repo, id)).toEqual(before);
    },
    SLOW,
  );

  test(
    '--dry-run of archive and of unarchive: only br reads, nothing changes; control: the real runs write',
    async () => {
      const w = world();
      const {id} = await ask(w.other, '3', 'Merge the two atlas layers?');
      const before = snapshot(w.other.repo, id);
      const dry = brCallsDuring(() => item(w, id, 'archive', {dryRun: true}));
      expect(dry.result.exitCode).toBe(0);
      expect(dry.result.json).toMatchObject({
        closeReason: archivedReason('Justin'),
        written: false,
      });
      expect(dry.subcommands.length).toBeGreaterThan(0);
      expect(writesIn(dry.subcommands)).toEqual([]);
      expect(snapshot(w.other.repo, id)).toEqual(before);

      const real = brCallsDuring(() => item(w, id, 'archive'));
      expect(real.subcommands).toContain('close');
      const closed = snapshot(w.other.repo, id);

      const dryBack = brCallsDuring(() =>
        item(w, id, 'unarchive', {dryRun: true}),
      );
      expect(dryBack.result.exitCode).toBe(0);
      expect(dryBack.result.json.written).toBe(false);
      expect(writesIn(dryBack.subcommands)).toEqual([]);
      expect(snapshot(w.other.repo, id)).toEqual(closed);

      const back = brCallsDuring(() => item(w, id, 'unarchive'));
      expect(back.subcommands).toContain('reopen');
    },
    SLOW,
  );

  test(
    'the CLI: --json prints one object with closeReason; --help names the command',
    async () => {
      const w = world();
      const {id} = await ask(w.other, '2', 'Turn off the old alarm?');
      const run = cli(w, ['item', 'archive', id, '--by', 'mayor', '--json']);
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
      expect(json.closeReason).toBe(archivedReason('mayor'));
      const help = cli(w, ['--help']);
      expect(help.stdout.replaceAll(/\s+/g, ' ')).toContain('item <op> <id>');
    },
    SLOW,
  );
});
