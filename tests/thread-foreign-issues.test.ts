/**
 * home-base-5igc3.97 D14 (dispatch home-base-5igc3.97.2): a store shared with
 * Justin's own issues. Life's holds issues that look like the tools' beads
 * (types question, ask, thread, docs, task; two bare `request` labels) and
 * carry no tool label. None may be listed or counted as a session's.
 * Fixtures are built from life's counts only, scaled down, plus bare `ask`,
 * `fyi` and `reply` labels to be stricter than life is.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {runBr} from '../src/beads/br';
import {sessionRecordsJson} from '../src/thread/inbox-records';
import {decideLastRequestNudge, decideNudge} from '../src/thread/nudge';
import {highestNumberInExports} from '../src/thread/question-counter';
import {lookUpSessionBeads} from '../src/thread/search';
import {ensureSessionBead} from '../src/thread/session-bead';
import {readInbox} from '../src/thread/session-inbox';
import {runThreadStatus} from '../src/thread/session-report';
import {readSessionTree} from '../src/thread/session-tree';
import {captureWriteStdout} from './capture-stdout';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';

/** Justin's own issues: [type, labels]. Every title carries FOREIGN. */
const FOREIGN: [string, string[]][] = [
  ['question', []],
  ['question', []],
  ['ask', []],
  ['ask', []],
  ['ask', ['ask']],
  ['thread', []],
  ['docs', []],
  ['docs', ['fyi']],
  ['docs', ['reply']],
  ['task', ['request']],
  ['task', ['request']],
  ['task', []],
  ['session', []],
];

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

function world(sb: Sandbox): Record<string, string | undefined> {
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {enabled: true, nudge: true, sessionBeads: true},
      },
    }),
  );
  return {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    XDG_CONFIG_HOME: xdg,
  };
}

function brIn(root: string, args: string[]): string {
  const ran = runBr(root, args);
  if (!ran.ok) throw new Error(`br ${args[0]} failed: ${ran.reason ?? '?'}`);
  return ran.stdout.trim();
}

/** The session tree must hold only the session's own beads. */
function expectOnlyOwn(
  tree: ReturnType<typeof readSessionTree>,
  own: readonly string[],
): void {
  const seen = [
    ...tree.requests.flatMap((node) => [
      node.request,
      ...node.children,
      ...node.questions,
    ]),
    ...tree.questions,
    ...tree.records,
  ];
  expect(seen.filter((issue) => issue.title.includes('FOREIGN'))).toEqual([]);
  expect(seen.map((issue) => issue.id).sort()).toEqual([...own].sort());
}

describe('foreign issues in a br store', () => {
  test('thread status and the session tree list none of Justin’s own look-alike issues', async () => {
    needBr();
    const sb = createSandbox();
    sandboxes.push(sb);
    const env = world(sb);
    const root = initRepo(sb, 'life', {'README.md': '# life\n'});
    brIn(root, ['init', '--prefix', 'jl', '-q']);
    const foreignIds: string[] = [];
    for (const [index, [type, labels]] of FOREIGN.entries()) {
      foreignIds[index] = brIn(root, [
        'create',
        `FOREIGN ${index} ${type}`,
        '-t',
        type,
        ...labels.flatMap((label) => ['-l', label]),
        '--silent',
      ]);
    }
    const bead = ensureSessionBead({
      cwd: root,
      env,
      firstPrompt: {at: '2026-12-18T09:00:00.000Z', text: 'Own work'},
      now: new Date('2026-12-18T09:00:01.000Z'),
      sessionId: SESSION,
    });
    expect(bead.kind).toBe('created');
    if (bead.kind !== 'created') return;
    const request = brIn(root, [
      'create',
      'Own request',
      '-l',
      'request',
      '-l',
      `sid:${SESSION}`,
      '--silent',
    ]);
    const question = brIn(root, [
      'create',
      'Own question',
      '-t',
      'question',
      '-l',
      'ask',
      '-l',
      `sid:${SESSION}`,
      '-l',
      'qid:101',
      '--parent',
      bead.beadId,
      '--silent',
    ]);
    const fyi = brIn(root, [
      'create',
      'Own fyi',
      '-t',
      'docs',
      '-l',
      'fyi',
      '-l',
      `sid:${SESSION}`,
      '--silent',
    ]);
    // A foreign request in progress must not count as the session's.
    const foreignRequest = foreignIds[9] ?? '';
    brIn(root, ['update', foreignRequest, '--status', 'in_progress']);

    const tree = readSessionTree({
      beadsDirs: [join(root, '.beads')],
      sessionBeadId: bead.beadId,
      sessionId: SESSION,
    });
    expect(tree.problems).toEqual([]);
    expectOnlyOwn(tree, [request, question, fyi]);

    // The inbox and its records (Triage reads `thread inbox --json`).
    const inbox = await readInbox({
      cwd: root,
      days: 30,
      env,
      hidePrivate: false,
      now: new Date('2026-12-18T10:00:00.000Z'),
      repo: null,
      sessionIds: new Set([SESSION]),
    });
    if (inbox.kind !== 'read') throw new Error(inbox.reason);
    const [row] = inbox.read.rows;
    expect(inbox.read.rows).toHaveLength(1);
    expect(JSON.stringify(inbox.read.rows)).toContain('Own request');
    expect(JSON.stringify(inbox.read.rows)).not.toContain('FOREIGN');
    if (row == null) throw new Error('no inbox row');
    const records = JSON.stringify(sessionRecordsJson(row));
    expect(records).toContain('Own fyi');
    expect(records).not.toContain('FOREIGN');

    // The nudge: closing Justin's own `request` is no request of the session.
    const payload = (command: string): string =>
      JSON.stringify({
        cwd: root,
        session_id: SESSION,
        tool_input: {command},
        tool_name: 'Bash',
        tool_response: {stderr: '', stdout: ''},
      });
    const now = new Date('2026-12-18T10:00:00.000Z');
    const closedForeign = await decideLastRequestNudge({
      env,
      now,
      raw: payload(`br close ${foreignRequest} --reason x`),
    });
    expect(closedForeign).toEqual({
      kind: 'silent',
      why: `closed no request of this session (${foreignRequest})`,
    });
    // The commit nudge: the foreign in_progress request does not silence it.
    const commit = await decideNudge({
      env,
      now,
      raw: payload("git commit -m 'x'"),
    });
    expect(commit.kind).toBe('speak');

    // Question numbering: only the tools' qid: labels count.
    const highest = highestNumberInExports([join(root, '.beads')]);
    expect(highest).toMatchObject({kind: 'read', max: 101});

    // Search reads a repo store only for the session bead the index names.
    const looked = lookUpSessionBeads([SESSION], env).get(SESSION);
    expect(looked).toMatchObject({beadId: bead.beadId, kind: 'found'});
    expect(JSON.stringify(looked)).not.toContain('FOREIGN');

    const chunks: string[] = [];
    const out = captureWriteStdout((text) => chunks.push(text));
    const log = spyOn(console, 'log').mockImplementation((...args) => {
      chunks.push(args.join(' '));
    });
    try {
      await runThreadStatus({
        cwd: root,
        env,
        sessionId: null,
        style: {color: false, width: 200},
        timeZone: 'UTC',
      } as Parameters<typeof runThreadStatus>[0]);
    } finally {
      out.mockRestore();
      log.mockRestore();
    }
    const printed = chunks.join('\n');
    expect(printed).toContain('Own request');
    expect(printed).not.toContain('FOREIGN');
    // Nothing of Justin's was written: every foreign issue is as created.
    const exported = readFileSync(join(root, '.beads', 'issues.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.includes('FOREIGN'))
      .map(
        (line) =>
          JSON.parse(line) as {id: string; labels?: string[]; status: string},
      );
    expect(exported).toHaveLength(FOREIGN.length);
    for (const issue of exported) {
      // The one the test itself set in progress, and nothing else changed.
      expect(issue.status).toBe(
        issue.id === foreignRequest ? 'in_progress' : 'open',
      );
      expect((issue.labels ?? []).some((label) => label.includes(':'))).toBe(
        false,
      );
    }
  });
});

describe('foreign issues in a bd export', () => {
  test('the session tree reads bd’s export shape and lists none of them', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const beadsDir = join(sb.path, 'life', '.beads');
    mkdirSync(join(beadsDir, 'embeddeddolt'), {recursive: true});
    writeFileSync(
      join(beadsDir, 'metadata.json'),
      JSON.stringify({backend: 'dolt'}),
    );
    writeFileSync(
      join(sb.path, 'life', 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {thread: {tracker: 'bd'}}}),
    );
    const at = '2026-12-18T09:00:00Z';
    const record = (
      id: string,
      title: string,
      type: string,
      labels: string[],
      parent: null | string = null,
    ): string =>
      JSON.stringify({
        _type: 'issue',
        created_at: at,
        id,
        issue_type: type,
        labels,
        priority: 2,
        status: 'open',
        title,
        updated_at: at,
        ...(parent == null
          ? {}
          : {
              dependencies: [
                {
                  created_at: at,
                  depends_on_id: parent,
                  issue_id: id,
                  type: 'parent-child',
                },
              ],
            }),
      });
    const lines = FOREIGN.map(([type, labels], index) =>
      record(`jl-f${index}`, `FOREIGN ${index} ${type}`, type, labels),
    );
    lines.push(
      record('jl-s1', 'Session', 'session', [`sid:${SESSION}`]),
      record('jl-r1', 'Own request', 'task', ['request', `sid:${SESSION}`]),
      record(
        'jl-q1',
        'Own question',
        'question',
        ['ask', `sid:${SESSION}`],
        'jl-s1',
      ),
    );
    writeFileSync(join(beadsDir, 'issues.jsonl'), `${lines.join('\n')}\n`);
    const tree = readSessionTree({
      beadsDirs: [beadsDir],
      sessionBeadId: 'jl-s1',
      sessionId: SESSION,
    });
    expect(tree.problems).toEqual([]);
    expect(tree.session?.id).toBe('jl-s1');
    expectOnlyOwn(tree, ['jl-r1', 'jl-q1']);
  });
});

// One thread status against a REAL bd 1.1.0 store (home-base-5igc3.97.5 AC 3):
// home-base's devDependency, or JUSTIN_SDK_BD_BIN. Skipped, loudly, when absent.
const bdBin =
  process.env.JUSTIN_SDK_BD_BIN ??
  join(
    import.meta.dir,
    '..',
    '..',
    '..',
    'node_modules',
    '@beads',
    'bd',
    'bin',
    'bd',
  );
const bdVersion = existsSync(bdBin)
  ? spawnSync(bdBin, ['--version'], {cwd: tmpdir(), encoding: 'utf8'}).stdout
  : '';
const realBd = bdVersion.includes('bd version 1.1.0');
if (!realBd) {
  console.warn(
    `⚠️  SKIPPING the real-bd foreign-issue test: no bd 1.1.0 at ${bdBin}. Run \`bun install\` at home-base's root (sandbox off), or set JUSTIN_SDK_BD_BIN.`,
  );
}

/** One look-alike per shape life holds: [type, labels]. */
const FOREIGN_BD: [string, string[]][] = [
  ['question', []],
  ['ask', ['ask']],
  ['thread', []],
  ['docs', ['fyi']],
  ['task', ['request']],
];

describe.skipIf(!realBd)('foreign issues in a real bd store', () => {
  test('thread status lists, counts and writes none of them', async () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const env = {...world(sb), JUSTIN_SDK_BD_BIN: bdBin};
    const root = initRepo(sb, 'life', {
      'justin-sdk.config.json': JSON.stringify({
        componentConfig: {thread: {tracker: 'bd'}},
      }),
    });
    const bd = (args: string[]): string => {
      const proc = spawnSync(bdBin, args, {cwd: root, encoding: 'utf8'});
      if (proc.status !== 0) {
        throw new Error(`bd ${args.join(' ')}: ${proc.stderr}`);
      }
      return proc.stdout.trim();
    };
    bd(['init', '--prefix', 'jl', '--non-interactive', '--quiet']);
    bd(['config', 'set', 'types.custom', 'docs,question,thread,ask,session']);
    for (const [index, [type, labels]] of FOREIGN_BD.entries()) {
      bd([
        'create',
        `FOREIGN ${index} ${type}`,
        '-t',
        type,
        ...labels.flatMap((label) => ['-l', label]),
        '--silent',
      ]);
    }
    const bead = ensureSessionBead({
      cwd: root,
      env,
      firstPrompt: {at: '2026-12-18T09:00:00.000Z', text: 'Own work'},
      now: new Date('2026-12-18T09:00:01.000Z'),
      sessionId: SESSION,
    });
    if (bead.kind !== 'created') {
      throw new Error(`no session bead: ${JSON.stringify(bead)}`);
    }
    bd([
      'create',
      'Own request',
      '-l',
      'request',
      '-l',
      `sid:${SESSION}`,
      '--silent',
    ]);
    // A direct bd write leaves the throttled auto-export behind (epic B14);
    // the adapter exports after each of its writes, so do as it does.
    bd(['export', '-o', join(root, '.beads', 'issues.jsonl')]);

    const chunks: string[] = [];
    const out = captureWriteStdout((text) => chunks.push(text));
    const log = spyOn(console, 'log').mockImplementation((...args) => {
      chunks.push(args.join(' '));
    });
    try {
      await runThreadStatus({
        cwd: root,
        env,
        sessionId: null,
        style: {color: false, width: 200},
        timeZone: 'UTC',
      } as Parameters<typeof runThreadStatus>[0]);
    } finally {
      out.mockRestore();
      log.mockRestore();
    }
    const printed = chunks.join('\n');
    expect(printed).toContain('Own request');
    expect(printed).not.toContain('FOREIGN');
    // Nothing of Justin's was written, read from bd itself.
    const listed = JSON.parse(
      bd(['list', '--json', '--all', '--limit', '0']),
    ) as {
      labels?: string[];
      status: string;
      title: string;
    }[];
    const foreign = listed.filter((issue) => issue.title.includes('FOREIGN'));
    expect(foreign).toHaveLength(FOREIGN_BD.length);
    for (const issue of foreign) {
      expect(issue.status).toBe('open');
      expect((issue.labels ?? []).some((label) => label.includes(':'))).toBe(
        false,
      );
    }
  });
});
