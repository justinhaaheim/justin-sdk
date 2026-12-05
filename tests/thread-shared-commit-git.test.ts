/**
 * home-base-qzftf.24.2: every session's commits in one checkout from ONE
 * `git log` and ONE `git cat-file --batch-check`, with each session getting
 * exactly what its own calls gave.
 *
 * The repo is built with fast-import so its committer times go BACKWARDS on
 * main (m3 is older than its parent m2): git's `--since` stops at m3 and never
 * reaches m2, so a session whose own walk starts after m3's time must not be
 * given m2, although m2's time lies inside its window. A filter by time would
 * give it; the cut at the first older line does not.
 */

import type {CommitEvidence, GitRun} from '../src/thread/session-commits';
import type {Sandbox} from './sandbox';

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {attributeCommits, windowLogArgs} from '../src/thread/session-commits';
import {
  attributeCommitsShared,
  type CheckoutGitRunner,
  parseWindowLog,
  sinceSeconds,
  windowLogPrefix,
} from '../src/thread/session-commits-shared';
import {
  COMMITS_NOT_SETTLED,
  createLoadCache,
  type GitMeasurements,
  measured,
  measureGit,
  settleSharedCommits,
} from '../src/thread/session-model';
import {initRepo} from './git-fixtures';
import {createSandbox} from './sandbox';
import {bashCallRecords} from './transcript-records';

/** Committer times, in seconds: 2030-03-17T17:46:40Z and on. */
const T0 = 1_900_000_000;

function run(cwd: string, args: string[], input?: string): GitRun {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    ...(input == null ? {} : {input}),
  });
  if (result.error != null) {
    return {kind: 'error', message: result.error.message};
  }
  return result.status === 0
    ? {kind: 'ok', stdout: result.stdout}
    : {kind: 'exit', status: result.status ?? -1, stderr: result.stderr.trim()};
}

function ok(gitRun: GitRun): string {
  if (gitRun.kind !== 'ok') throw new Error(JSON.stringify(gitRun));
  return gitRun.stdout;
}

/** A runner on the real repo that records every call it is asked for. */
function countingRunner(cwd: string): {
  calls: string[][];
  runner: CheckoutGitRunner;
} {
  const calls: string[][] = [];
  return {
    calls,
    runner: async (args, input) => {
      calls.push(args);
      return await Promise.resolve(run(cwd, args, input));
    },
  };
}

let sb: Sandbox;
let repo: string;
const sha = new Map<string, string>();

beforeAll(() => {
  sb = createSandbox();
  repo = initRepo(sb, 'shared-commit-git', {'README.md': '# r\n'});
  const commits: [string, string, number, string | null][] = [
    // [name, ref, committer time offset, parent]
    ['m1', 'refs/heads/skewed', 0, null],
    ['m2', 'refs/heads/skewed', 200, 'm1'],
    ['m3', 'refs/heads/skewed', 100, 'm2'],
    ['m4', 'refs/heads/skewed', 400, 'm3'],
    ['s1', 'refs/heads/side', 300, 'm1'],
    ['s2', 'refs/heads/side', 300, 's1'],
    ['o1', 'refs/heads/other', 400, 'm1'],
  ];
  const marks = new Map(commits.map(([name], index) => [name, index + 1]));
  let stream = '';
  for (const [name, ref, offset, parent] of commits) {
    const message = `${name}\n`;
    stream += `commit ${ref}\nmark :${marks.get(name)}\ncommitter T <t@t> ${T0 + offset} +0000\ndata ${Buffer.byteLength(message)}\n${message}`;
    if (parent != null) stream += `from :${marks.get(parent)}\n`;
    stream += '\n';
  }
  stream += `reset refs/tags/v1\nfrom :${marks.get('m3')}\n\n`;
  ok(run(repo, ['fast-import', '--quiet'], stream));
  for (const [name] of commits) {
    const message = ok(
      run(repo, ['log', '--all', '--format=%H %s', `--grep=^${name}$`]),
    );
    sha.set(name, message.split(' ')[0] ?? '');
  }
});

afterAll(() => {
  sb.cleanup();
});

function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

/** The full sha of a fixture commit; a name the fixture lacks is a broken test. */
function shaOf(name: string): string {
  const full = sha.get(name);
  if (full == null || full === '') throw new Error(`no commit ${name}`);
  return full;
}

/** A session's evidence: one `git commit` call from `start` to `end` (seconds), and its confirmation lines. */
function evidence(
  window: [number, number] | null,
  shorts: string[] = [],
): Pick<CommitEvidence, 'calls' | 'confirmations'> {
  return {
    calls:
      window == null
        ? []
        : [
            {
              command: `git commit -qm 'at ${window[0]}'`,
              endedAt: iso(window[1]),
              file: 'transcript.jsonl',
              startedAt: iso(window[0]),
            },
          ],
    confirmations: shorts.map((shortSha) => ({
      file: 'transcript.jsonl',
      shortSha,
      subject: 'x',
    })),
  };
}

describe('git reads --since=<ISO> to the whole second', () => {
  test('sinceSeconds is what git rev-parse --since prints', () => {
    for (const ms of [
      T0 * 1000,
      T0 * 1000 + 1,
      T0 * 1000 + 499,
      T0 * 1000 + 500,
      T0 * 1000 + 999,
      (T0 + 1) * 1000 - 1,
    ]) {
      const parsed = ok(
        run(repo, ['rev-parse', `--since=${new Date(ms).toISOString()}`]),
      );
      expect(parsed.trim()).toBe(`--max-age=${sinceSeconds(ms)}`);
    }
  });
});

describe('windowLogPrefix', () => {
  const thresholds = [
    T0 - 1,
    T0,
    T0 + 50,
    T0 + 100,
    T0 + 150,
    T0 + 150.5,
    T0 + 200,
    T0 + 250,
    T0 + 299.999,
    T0 + 300,
    T0 + 350,
    T0 + 400,
    T0 + 401,
  ];

  test('cuts the earliest walk to exactly what each later walk prints, in its order', () => {
    const shared = ok(run(repo, windowLogArgs((T0 - 1) * 1000)));
    for (const seconds of thresholds) {
      const own = ok(run(repo, windowLogArgs(seconds * 1000)));
      expect({
        seconds,
        stdout: windowLogPrefix(shared, sinceSeconds(seconds * 1000)),
      }).toEqual({seconds, stdout: own});
    }
  });

  test('the fixture is skewed: a filter by time would differ (the reason it is a cut)', () => {
    const shared = ok(run(repo, windowLogArgs((T0 - 1) * 1000)));
    const own = ok(run(repo, windowLogArgs((T0 + 150) * 1000)));
    const filtered = shared
      .split('\n')
      .filter((line) => Number(line.split(' ')[1]) >= T0 + 150)
      .join('\n');
    expect(filtered).toContain(shaOf('m2'));
    expect(own).not.toContain(shaOf('m2'));
  });

  test('a line that is not <sha> <seconds> means no cut at all', () => {
    expect(windowLogPrefix(`${'a'.repeat(40)} ${T0}\nnot a line\n`, T0)).toBe(
      null,
    );
    expect(windowLogPrefix('', T0)).toBe('');
  });

  test('a blank line, stray whitespace or a missing last newline means no cut at all (home-base-qzftf.24.3)', () => {
    const line = `${'a'.repeat(40)} ${T0}`;
    for (const stdout of [
      `${line}\n\n${line}\n`,
      ` ${line}\n`,
      `${line} \n`,
      `${line}\r\n`,
      line,
    ]) {
      expect({parsed: parseWindowLog(stdout), stdout}).toEqual({
        parsed: null,
        stdout,
      });
      expect(windowLogPrefix(stdout, T0)).toBe(null);
    }
    expect(parseWindowLog(`${line}\n${line}\n`)?.seconds).toEqual([T0, T0]);
  });
});

describe('attributeCommitsShared', () => {
  const short = (name: string): string => shaOf(name).slice(0, 9);

  function requests(): Pick<CommitEvidence, 'calls' | 'confirmations'>[] {
    return [
      // A: one window over the whole history, and a confirmation line.
      evidence([T0 - 10, T0 + 500], [short('m4')]),
      // B: m2's time is in its window, but its own walk stops at m3.
      evidence([T0 + 151, T0 + 201]),
      // C: a window that starts mid-second.
      evidence([T0 + 300.5, T0 + 300.6]),
      // D: no commit call; one sha A names too, and one that does not resolve.
      evidence(null, [short('m4'), 'deadbee0']),
      // E: an undated commit call: its own answer is a failure.
      {
        calls: [
          {
            command: 'git commit -qm undated',
            endedAt: null,
            file: 'transcript.jsonl',
            startedAt: null,
          },
        ],
        confirmations: [],
      },
    ];
  }

  test("each session gets exactly its own calls' answer, from one log and one cat-file", async () => {
    const own = countingRunner(repo);
    const expected = await Promise.all(
      requests().map(
        async (request) =>
          await attributeCommits(
            request,
            async (args) => await own.runner(args),
            async (args, input) => await own.runner(args, input),
          ),
      ),
    );
    const shared = countingRunner(repo);
    const answers = await attributeCommitsShared(requests(), shared.runner);
    expect(answers).toEqual(expected);
    // The answers are the ones the scenario is about.
    const value = (index: number): unknown => {
      const answer = answers[index];
      return answer?.ok === true ? answer.value : answer;
    };
    expect(value(0)).toMatchObject({count: 7});
    expect(value(1)).toMatchObject({count: 0, shas: []});
    expect(value(2)).toMatchObject({
      count: 2,
      shas: [shaOf('s2'), shaOf('s1')],
    });
    expect(value(3)).toMatchObject({count: 1, unresolved: ['deadbee0']});
    expect(answers[4]?.ok).toBe(false);
    // One process per session and call before; two for the checkout now.
    expect(own.calls.length).toBe(5);
    expect(shared.calls.map((args) => args[0])).toEqual(['cat-file', 'log']);
  });

  test('the shared log is read once for the checkout, however many sessions share it (home-base-qzftf.24.3)', async () => {
    // Six sessions with a window each, every one cut at a different line.
    const sessions = [
      evidence([T0 - 10, T0 + 500]),
      evidence([T0 + 99, T0 + 101]),
      evidence([T0 + 151, T0 + 201]),
      evidence([T0 + 299, T0 + 301]),
      evidence([T0 + 300.5, T0 + 300.6]),
      evidence([T0 + 399, T0 + 401]),
    ];
    const own = countingRunner(repo);
    const expected = await Promise.all(
      sessions.map(
        async (request) =>
          await attributeCommits(
            request,
            async (args) => await own.runner(args),
            async (args, input) => await own.runner(args, input),
          ),
      ),
    );
    const shared = countingRunner(repo);
    const reads: string[] = [];
    const answers = await attributeCommitsShared(
      sessions,
      shared.runner,
      (stdout) => {
        reads.push(stdout);
        return parseWindowLog(stdout);
      },
    );
    expect(answers).toEqual(expected);
    expect(reads.length).toBe(1);
    expect(shared.calls.map((args) => args[0])).toEqual(['log']);
    // The sessions' answers differ, so each got its own cut.
    expect(
      new Set(answers.map((answer) => answer.ok && answer.value.count)).size,
    ).toBeGreaterThan(2);
  });

  /** A runner that answers from `answer`, recording each call. */
  function scripted(answer: (args: string[], input?: string) => GitRun): {
    calls: string[][];
    runner: CheckoutGitRunner;
  } {
    const calls: string[][] = [];
    return {
      calls,
      runner: async (args, input) => {
        calls.push(args);
        return await Promise.resolve(answer(args, input));
      },
    };
  }

  test('a shared log that fails is never served: each session runs its own, and its own failure is its answer', async () => {
    const script = scripted((args) =>
      args[0] === 'log'
        ? {kind: 'exit', status: 128, stderr: 'fatal: bad object'}
        : {kind: 'ok', stdout: ''},
    );
    const windows: [number, number][] = [
      [T0 - 10, T0 + 500],
      [T0 + 151, T0 + 201],
    ];
    const answers = await attributeCommitsShared(
      windows.map((window) => evidence(window)),
      script.runner,
    );
    expect(answers).toEqual(
      windows.map((window) => ({
        ok: false,
        reason: `git ${windowLogArgs((window[0] - 1) * 1000).join(' ')} exited 128: fatal: bad object`,
      })),
    );
    // The shared log, then each session's own.
    expect(script.calls.length).toBe(3);
  });

  test("a shared log that fails while a session's own succeeds gives that session its own answer", async () => {
    let logs = 0;
    const script = scripted((args) => {
      if (args[0] !== 'log') return {kind: 'ok', stdout: ''};
      logs += 1;
      return logs === 1
        ? {kind: 'error', message: 'spawn failed'}
        : run(repo, args);
    });
    const answers = await attributeCommitsShared(
      [evidence([T0 + 299, T0 + 301])],
      script.runner,
    );
    expect(answers[0]).toMatchObject({ok: true, value: {count: 2}});
  });

  test('a shared log line that cannot be read is never cut: each session runs its own', async () => {
    const script = scripted((args) =>
      args[0] === 'log' && script.calls.length === 1
        ? {kind: 'ok', stdout: `${shaOf('m4')} ${T0 + 400}\ngarbage\n`}
        : run(repo, args),
    );
    const answers = await attributeCommitsShared(
      [evidence([T0 + 399, T0 + 401]), evidence([T0 + 299, T0 + 301])],
      script.runner,
    );
    expect(answers.map((answer) => answer.ok && answer.value.count)).toEqual([
      2, 2,
    ]);
    expect(script.calls.length).toBe(3);
  });

  test('a shared cat-file whose lines do not match its names is never split: each session runs its own batch', async () => {
    const script = scripted((args, input) =>
      args[0] === 'cat-file' && script.calls.length === 1
        ? {kind: 'ok', stdout: 'one line only\n'}
        : run(repo, args, input),
    );
    const answers = await attributeCommitsShared(
      [evidence(null, [short('m4')]), evidence(null, [short('s1')])],
      script.runner,
    );
    expect(answers).toEqual([
      {
        ok: true,
        value: {
          count: 1,
          shas: [shaOf('m4')],
          source: 'transcript',
          unmatchedCalls: [],
          unresolved: [],
        },
      },
      {
        ok: true,
        value: {
          count: 1,
          shas: [shaOf('s1')],
          source: 'transcript',
          unmatchedCalls: [],
          unresolved: [],
        },
      },
    ]);
    expect(script.calls.map((args) => args[0])).toEqual([
      'cat-file',
      'cat-file',
      'cat-file',
    ]);
  });
});

describe('measureGit with shared commit calls', () => {
  function transcriptOf(name: string, window: [number, number]): string {
    const dir = join(sb.path, 'projects');
    mkdirSync(dir, {recursive: true});
    const path = join(dir, `${name}.jsonl`);
    const records = bashCallRecords({
      at: iso(window[0]),
      command: `git commit -qm '${name}'`,
      cwd: repo,
      endAt: iso(window[1]),
      id: `toolu_${name}`,
      output: '',
      sessionId: name,
    });
    writeFileSync(
      path,
      `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
    );
    return path;
  }

  test('commits are an unknown until settled, then what each session alone gets', async () => {
    const sessions: [string, [number, number]][] = [
      ['a0000000-0000-4000-8000-00000000000a', [T0 - 10, T0 + 500]],
      ['b0000000-0000-4000-8000-00000000000b', [T0 + 151, T0 + 201]],
    ];
    const paths = sessions.map(([name, window]) => transcriptOf(name, window));
    const measure = async (
      cache: ReturnType<typeof createLoadCache>,
      path: string,
    ): Promise<GitMeasurements> =>
      await measureGit({
        cache,
        checkout: repo,
        checkoutSource: 'logCwd',
        firstPromptAt: measured(iso(T0 - 100)),
        transcript: {ok: true, path},
      });
    const alone = await Promise.all(
      paths.map(async (path) => await measure(createLoadCache(), path)),
    );
    const cache = createLoadCache({shareCommitGit: true});
    const deferred = await Promise.all(
      paths.map(async (path) => await measure(cache, path)),
    );
    for (const git of deferred) {
      expect(git.commits).toEqual({ok: false, reason: COMMITS_NOT_SETTLED});
    }
    await settleSharedCommits(cache);
    expect(deferred.map((git) => git.commits)).toEqual(
      alone.map((git) => git.commits),
    );
    expect(deferred[0]?.commits).toMatchObject({ok: true, value: {count: 7}});
    expect(deferred[1]?.commits).toMatchObject({ok: true, value: {count: 0}});
    // Settled once: nothing waits any more.
    expect(cache.commitRequests).toEqual([]);
  });
});
