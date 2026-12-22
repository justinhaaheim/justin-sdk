/**
 * The real runner is exercised only with harmless commands (/bin/sh printing,
 * exiting, or killing itself). Everything else in the reclaim tests uses the
 * fake runner.
 */
import {describe, expect, test} from 'bun:test';

import {
  argvStartsWith,
  describeFailure,
  fakeRunner,
  realRunner,
} from '../src/command-runner';

describe('realRunner', () => {
  test('returns the exit code, stdout and stderr of a command that exits normally', () => {
    expect(
      realRunner(['/bin/sh', '-c', 'printf out; printf err >&2; exit 3']),
    ).toEqual({status: 3, stderr: 'err', stdout: 'out'});
  });

  test('an output larger than 1 MB comes back whole, where execSync would throw ENOBUFS', () => {
    const result = realRunner([
      '/bin/sh',
      '-c',
      "head -c 3000000 /dev/zero | tr '\\000' a",
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBe(3_000_000);
  });

  test('a command that cannot be spawned is status null, never 0, with the reason in stderr', () => {
    const result = realRunner(['/nonexistent/reclaim-test-binary']);
    expect(result.status).toBeNull();
    expect(result.stderr).toContain('could not run');
  });

  test('a command killed by a signal is status null and names the signal', () => {
    const result = realRunner(['/bin/sh', '-c', 'kill -9 $$']);
    expect(result.status).toBeNull();
    expect(result.stderr).toContain('SIGKILL');
  });

  test('an empty argv is status null', () => {
    expect(realRunner([]).status).toBeNull();
  });
});

describe('fakeRunner', () => {
  test('answers an exact argv and records the call', () => {
    const fake = fakeRunner([
      {
        match: ['/usr/bin/du', '-sk', '/a'],
        respond: {status: 0, stdout: '1\t/a\n'},
      },
    ]);
    expect(fake.run(['/usr/bin/du', '-sk', '/a'])).toEqual({
      status: 0,
      stderr: '',
      stdout: '1\t/a\n',
    });
    expect(fake.calls).toEqual([
      {argv: ['/usr/bin/du', '-sk', '/a'], opts: {}},
    ]);
    expect(fake.called(['/usr/bin/du'])).toBe(true);
    expect(fake.called(['xcrun', 'simctl', 'delete'])).toBe(false);
  });

  test('tries rules in order, and a predicate rule can compute its response', () => {
    const fake = fakeRunner([
      {match: ['echo', 'first'], respond: {status: 0, stdout: 'exact'}},
      {
        match: (argv) => argv[0] === 'echo',
        respond: (argv) => ({status: 0, stdout: argv.slice(1).join(' ')}),
      },
    ]);
    expect(fake.run(['echo', 'first']).stdout).toBe('exact');
    expect(fake.run(['echo', 'second', 'call']).stdout).toBe('second call');
  });

  test('an unscripted command throws instead of returning a plausible failure', () => {
    const fake = fakeRunner([{match: ['a'], respond: {status: 0}}]);
    expect(() => fake.run(['xcrun', 'simctl', 'delete', 'X'])).toThrow(
      'no scripted response for xcrun simctl delete X',
    );
    // The call is still recorded, so a test can show it was attempted.
    expect(fake.called(['xcrun', 'simctl', 'delete'])).toBe(true);
  });
});

describe('helpers', () => {
  test('describeFailure names the command, how it ended, and its stderr', () => {
    expect(
      describeFailure(['/usr/bin/du', '-sk', '/a b'], {
        status: 1,
        stderr: 'du: /a b: Permission denied\n',
        stdout: '',
      }),
    ).toBe('`/usr/bin/du -sk "/a b"` exited 1: du: /a b: Permission denied');
    expect(describeFailure(['x'], {status: null, stderr: '', stdout: ''})).toBe(
      '`x` did not exit normally',
    );
  });

  test('argvStartsWith compares whole arguments', () => {
    expect(
      argvStartsWith(['xcrun', 'simctl', 'delete'], ['xcrun', 'simctl']),
    ).toBe(true);
    expect(
      argvStartsWith(['xcrun', 'simctl'], ['xcrun', 'simctl', 'delete']),
    ).toBe(false);
    expect(argvStartsWith(['xcrun', 'simctlx'], ['xcrun', 'simctl'])).toBe(
      false,
    );
  });
});
