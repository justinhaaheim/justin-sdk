/**
 * The suite timeout (home-base-2lwge). bun's per-test limit is 5000 ms by default, and a loaded Mac overran it in release runs: on 2026-11-15 and in the runs up to 2026-11-30, about 40 tests in about 25 files that normally take 2 to 4 s timed out at 5 s, nearly all of them thread-* tests that spawn br. bun's limit also SIGTERMs a child a test runs synchronously, so "br was killed (SIGTERM)" at 5031 ms was the same limit.
 *
 * D1: the value has ONE home, the `--timeout=<ms>` of package.json's `test` script, and every runner of the whole suite goes through that script with `bun run test`: sdk:publish's frozen-tree step (home-base src/sdk-publish/sdk-publish.ts, guarded by its own test there), scripts/test-timing.ts and scripts/test-parallel.ts (guarded here). Measured on bun 1.4.5: `bun test --timeout=<ms>` reaches every file of a serial run, hooks included; bunfig.toml's `[test] timeout` is ignored; a `setDefaultTimeout` in the preload reaches only the first file. A bare `bun test` still runs at 5000 ms.
 *
 * D2, why 60000 ms: the rule is at least twice the slowest test on the suite default (no timeout of its own and no setDefaultTimeout in its file) in a full serial run under memory strain, and below test:parallel's 180 s stall limit, which must stay above every timeout bun enforces. The measurement: `bun run test:timing run` at commit 83108af9 with the suite timeout at 30 s, 2026-12-05 11:17 to 12:27, why-slow memory and CPU both severe before and after (111 to 114 GB of process memory in 48 GB of RAM, 0 to 1% CPU idle), load average 96 at the start and 362 at the end: 8264 tests, 0 failed, wall 70 min 20 s. The slowest test on the suite default took 18.28 s (tests/thread-question-moved.test.ts, "a named bead that cannot be read is a could-not-check line"), so 30 s was under twice it (36.6 s), and 40 tests on the suite default passed between 5 s and 30 s, each a failure at bun's default. 60 s is 3.3 times that slowest test, room for a Mac loaded worse than that run, and a third of the stall limit. Every explicit timeout under 60 s on a test that spawns a process was raised to 60 s or removed with it (home-base-2lwge D3).
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

import {DEFAULT_STALL_SECONDS, parallelCommand} from '../scripts/test-parallel';
import {suiteTimeout} from '../scripts/test-stall-evidence';
import {timingCommand} from '../scripts/test-timing';

/** The suite timeout this file holds package.json to. Change both together, with new evidence. */
const SUITE_TIMEOUT_MS = 60_000;

const PACKAGE_JSON = join(import.meta.dir, '..', 'package.json');

describe('the suite timeout has one home: package.json’s test script', () => {
  test('the test script is bun test with the suite timeout', () => {
    const text = readFileSync(PACKAGE_JSON, 'utf8');
    const scripts = (JSON.parse(text) as {scripts: Record<string, string>})
      .scripts;
    expect(scripts.test).toBe(`bun test --timeout=${SUITE_TIMEOUT_MS}`);
    expect(suiteTimeout(text)).toMatchObject({
      kind: 'set',
      ms: SUITE_TIMEOUT_MS,
    });
  });

  test('it stays under the stall limit of test:parallel, which must outlast every timeout bun enforces', () => {
    expect(SUITE_TIMEOUT_MS).toBeLessThan(DEFAULT_STALL_SECONDS * 1000);
  });

  test('suiteTimeout tells a script without the flag, and an unreadable file, from a set value', () => {
    expect(suiteTimeout('{"scripts":{"test":"bun test"}}')).toEqual({
      kind: 'unset',
      script: 'bun test',
    });
    expect(suiteTimeout('{"scripts":{}}')).toEqual({
      kind: 'unset',
      script: null,
    });
    expect(suiteTimeout('not json').kind).toBe('unreadable');
    expect(
      suiteTimeout('{"scripts":{"test":"bun test --timeout=soon"}}').kind,
    ).toBe('unreadable');
    expect(
      suiteTimeout(
        '{\n  "scripts": {\n    "test": "bun test --timeout=1000 --timeout=2000"\n  }\n}\n',
      ),
    ).toEqual({
      kind: 'set',
      line: 3,
      ms: 2000,
      script: 'bun test --timeout=1000 --timeout=2000',
    });
  });
});

describe('every runner of the whole suite goes through bun run test', () => {
  test('test-timing run: bun run test under caffeinate, with its junit reporter and the extra arguments passed on', () => {
    expect(
      timingCommand('/usr/bin/caffeinate', '/out/junit.xml', ['--bail']),
    ).toEqual([
      '/usr/bin/caffeinate',
      '-i',
      process.execPath,
      'run',
      'test',
      '--reporter=junit',
      '--reporter-outfile=/out/junit.xml',
      '--bail',
    ]);
    expect(timingCommand(null, '/out/junit.xml', []).slice(0, 3)).toEqual([
      process.execPath,
      'run',
      'test',
    ]);
  });

  test('test-parallel: bun run test under caffeinate, with its workers, junit reporter and the extra arguments passed on', () => {
    expect(
      parallelCommand({
        caffeinate: '/usr/bin/caffeinate',
        extra: ['--bail'],
        junitPath: '/out/junit.xml',
        workers: 4,
      }),
    ).toEqual([
      '/usr/bin/caffeinate',
      '-i',
      process.execPath,
      'run',
      'test',
      '--parallel=4',
      '--reporter=junit',
      '--reporter-outfile=/out/junit.xml',
      '--bail',
    ]);
    expect(
      parallelCommand({
        caffeinate: null,
        extra: [],
        junitPath: '/out/junit.xml',
        workers: 2,
      }).slice(0, 3),
    ).toEqual([process.execPath, 'run', 'test']);
  });
});
