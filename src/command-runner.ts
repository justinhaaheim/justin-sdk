/**
 * command-runner — an external command run through a CommandRunner, so tests
 * drive a fake one and never touch the real machine. home-base's reclaim runs
 * every command this way (epic home-base-rlep1, D15), and so do the
 * paired-device reader (physical-devices.ts) and repo-status's device part.
 *
 * The real runner is spawnSync with a 256 MiB buffer. execSync's 1 MB default
 * THROWS (ENOBUFS) on a big output, and `du` or `simctl list -j` over a large
 * tree can exceed it. A command that could not be spawned, or was killed by a
 * signal, comes back with `status: null` and the reason in `stderr`, so the
 * result shape stays the one the epic specified and a caller can still name
 * what failed.
 */
import {spawnSync} from 'node:child_process';

export interface RunOptions {
  cwd?: string;
  input?: string;
  timeoutMs?: number;
}

export interface RunResult {
  /** The exit code, or null when the command did not exit normally. */
  status: number | null;
  stderr: string;
  stdout: string;
}

export type CommandRunner = (
  argv: readonly string[],
  opts?: RunOptions,
) => RunResult;

/** 256 MiB. Anything at or below 1 MB would throw ENOBUFS on a large `du` or `simctl` listing. */
export const RUNNER_MAX_BUFFER = 256 * 1024 * 1024;

/** The real runner: spawnSync, no shell, a large buffer. Never throws. */
export function realRunner(
  argv: readonly string[],
  opts: RunOptions = {},
): RunResult {
  const [command, ...args] = argv;
  if (command == null || command === '') {
    return {status: null, stderr: 'runner: empty argv', stdout: ''};
  }
  const result = spawnSync(command, args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    input: opts.input,
    maxBuffer: RUNNER_MAX_BUFFER,
    timeout: opts.timeoutMs,
  });
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr : '';
  const problems: string[] = [];
  if (result.error != null) {
    problems.push(`runner: ${command} could not run: ${result.error.message}`);
  }
  if (result.signal != null) {
    problems.push(`runner: ${command} was killed by ${result.signal}`);
  }
  return {
    status: result.error == null ? result.status : null,
    stderr: problems.length === 0 ? stderr : [stderr, ...problems].join('\n'),
    stdout,
  };
}

/** `argv` as one readable line, for messages that must name the command. */
export function describeCommand(argv: readonly string[]): string {
  return argv
    .map((arg) => (/^[\w./:=@,+-]+$/.test(arg) ? arg : JSON.stringify(arg)))
    .join(' ');
}

/** "`<command>` exited 1: <stderr>" — the message a refused guard carries (D9). */
export function describeFailure(
  argv: readonly string[],
  result: RunResult,
): string {
  const how =
    result.status == null
      ? 'did not exit normally'
      : `exited ${String(result.status)}`;
  const detail = result.stderr.trim();
  return `\`${describeCommand(argv)}\` ${how}${detail === '' ? '' : `: ${detail}`}`;
}

// ── Fake runner for tests ─────────────────────────────────────────────────────

export interface FakeResponse {
  status: number | null;
  stderr?: string;
  stdout?: string;
}

export interface FakeRule {
  /** An exact argv, or a predicate over it. */
  match: ((argv: readonly string[]) => boolean) | readonly string[];
  /** `opts` carries what the caller passed, such as `input` for stdin. */
  respond:
    | ((argv: readonly string[], opts: RunOptions) => FakeResponse)
    | FakeResponse;
}

export interface FakeCall {
  argv: readonly string[];
  opts: RunOptions;
}

export interface FakeRunner {
  /** True when some call's argv starts with `prefix`. */
  called: (prefix: readonly string[]) => boolean;
  /** Every call in order, matched or not. */
  calls: FakeCall[];
  run: CommandRunner;
}

function argvEquals(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((arg, index) => arg === b[index]);
}

export function argvStartsWith(
  argv: readonly string[],
  prefix: readonly string[],
): boolean {
  return (
    argv.length >= prefix.length &&
    prefix.every((arg, index) => arg === argv[index])
  );
}

/**
 * A scripted runner. Rules are tried in order and the first match answers.
 *
 * An UNSCRIPTED command throws instead of returning a plausible failure: a test
 * that reaches a command nobody scripted is testing something its author did
 * not think about, and a quiet `status: 1` could let it pass for the wrong
 * reason. Script a failure explicitly when the failure is what is under test.
 */
export function fakeRunner(rules: readonly FakeRule[] = []): FakeRunner {
  const calls: FakeCall[] = [];
  function run(argv: readonly string[], opts: RunOptions = {}): RunResult {
    calls.push({argv: [...argv], opts});
    const rule = rules.find((candidate) =>
      typeof candidate.match === 'function'
        ? candidate.match(argv)
        : argvEquals(candidate.match, argv),
    );
    if (rule == null) {
      throw new Error(
        `fake runner: no scripted response for ${describeCommand(argv)}`,
      );
    }
    const response =
      typeof rule.respond === 'function'
        ? rule.respond(argv, opts)
        : rule.respond;
    return {
      status: response.status,
      stderr: response.stderr ?? '',
      stdout: response.stdout ?? '',
    };
  }
  return {
    called: (prefix) => calls.some((call) => argvStartsWith(call.argv, prefix)),
    calls,
    run,
  };
}
