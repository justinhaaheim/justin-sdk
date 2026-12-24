#!/usr/bin/env bun
/**
 * e2e-justin-loop.ts — the justin-loop end-to-end fixture run
 * (home-base-1r6d.33.10).
 *
 * Everything under `tests/` runs the loop against a scripted fake: a fake
 * `claude`, a fake `br`, a fake clock. That proves the runner's own logic and
 * proves nothing about the seams — whether a real background session can even
 * SEE the helper the contract tells it to run, whether `claude stop` really
 * clears the row before the successor is dispatched, whether the JSON survives
 * a round trip through a real `br`. This script exercises exactly those seams,
 * against real `claude --bg` sessions on haiku, in a disposable git+beads repo.
 *
 * THE FIXTURE FOLDERS ARE FIXED (home-base-0aepv): `claude --bg` refuses a
 * folder Claude Code has not trusted, so every run rebuilds its repo inside
 * `${XDG_CACHE_HOME:-~/.cache}/justin-sdk/e2e-justin-loop/<scenario>/repo`,
 * which Justin trusts once by hand. scripts/e2e-justin-loop-fixture.ts holds
 * the lock, the emptying and the trust check, and refuses before anything is
 * dispatched.
 *
 * IT IS NOT PART OF `bun test`: it spends real quota, needs a logged-in
 * `claude`, and takes minutes. Run it by hand before every justin-loop release:
 *
 *     bun run e2e:justin-loop
 *
 * TWO SCENARIOS.
 *
 *   A. THE CHAIN. Session 1 is told to do nothing but write a `continue`
 *      handoff whose `next` is the successor's instructions; the runner stops
 *      it, confirms it is gone, boots session 2 from that bead; session 2
 *      claims the bead and writes a `done` handoff; the run ends at exit 0.
 *
 *      It runs with `--keep-final-session` (home-base-4k2kc K7), so it also
 *      proves that flag against a real `claude`: session 1, which a successor
 *      follows, is still stopped and confirmed gone before session 2 is
 *      dispatched, while session 2, whose handoff says done, is KEPT. Its
 *      ledger row says `stopOutcome: kept`, the run summary names it with the
 *      command that stops it, and it is still in the live `claude agents`
 *      listing after the runner exits. The cleanup sweep then stops and
 *      removes it like any other session of the run's.
 *
 *   B. THE DEMAND PATH. Session 1 is told to reply "ok" and stop — i.e. to end
 *      without a handoff. The runner must WAKE that same session, demand a
 *      handoff, get one, and end normally. `--max-sessions=1` bounds the spend.
 *      It runs without `--keep-final-session`.
 *
 * ASSERTIONS COME FROM ARTIFACTS, NOT FROM THE SCRIPT'S MEMORY of what it saw:
 * the fixture's committed `.beads/issues.jsonl`, the ledger `runs.jsonl`, the
 * runner's captured stdout, its exit code, the live `claude agents --json`
 * listing taken after the runner exits and before the cleanup
 * (`agents-before-cleanup.json`, K7), and a post-cleanup `claude agents --all`
 * sweep. Every run records those things into a directory, and `--replay <dir>`
 * re-runs the assertions over a recording without spawning anything — which is
 * how each assertion gets its negative control (doctor a recorded artifact,
 * replay, watch exactly one check go red). tests/e2e-justin-loop-replay.test.ts
 * does that over a hand-built recording on every `bun run test`.
 *
 * A failed measurement is never a passing check (critical rule 6): an
 * unreadable `issues.jsonl`, an unreadable ledger and an unreadable `claude
 * agents` listing each fail the check that depends on them, by name, rather
 * than degrading into "0 beads", "no rows" or "nothing left over". A recording
 * made before K7 has no pre-cleanup listing, and its replay fails that one
 * check, saying the artifact is missing.
 */
import type {AgentListing, LedgerRow} from '../src/justin-loop/runner';
import type {AgentsCapture, AgentsSweep} from './e2e-justin-loop-agents';
import type {Scenario, ScenarioDirs} from './e2e-justin-loop-fixture';

import {spawnSync} from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {
  captureAgents,
  listAgents,
  realClaudeCall,
  sweepAgents,
} from './e2e-justin-loop-agents';
import {fixtureRootFor, withFixtures} from './e2e-justin-loop-fixture';
import {gateSpend} from './spend-gate';

import {parseHandoff} from '../src/justin-loop/handoff';
import {lookupAgent, parseAgentListing} from '../src/justin-loop/runner';
import {getPinnedToolVersion} from '../src/setup-helpers';

const REPO_ROOT = join(import.meta.dirname, '..');
const CLI = join(REPO_ROOT, 'src', 'cli.ts');

const DIM = '[2m';
const RESET = '[0m';
const BOLD = '[1m';
const GREEN = '[32m';
const RED = '[31m';
const YELLOW = '[33m';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One assertion. `ok: false` is the only thing that fails the run. */
export interface Check {
  /** What was actually measured — printed for passes and failures alike. */
  detail: string;
  name: string;
  ok: boolean;
}

/** A bead as `.beads/issues.jsonl` writes it (the committed artifact). */
interface BeadRow {
  createdAt: string | null;
  id: string;
  labels: string[];
  /** Absent in the file when the bead's notes were never set. */
  notes: string | null;
  status: string;
  title: string;
}

/** The file the pre-cleanup `claude agents` listing is recorded in (K7). */
export const PRE_CLEANUP_LISTING_FILE = 'agents-before-cleanup.json';

/**
 * The live `claude agents --json` listing taken after the runner exited and
 * before the cleanup (home-base-4k2kc.3, K7), as a replay reads it back.
 *
 * Three facts, never collapsed into one (critical rule 7): the recording has
 * no such file (it was made before K7), the listing could not be read (the
 * capture failed when it was taken, or the file cannot be read now), or it
 * was read. Only `listed` can make the K7 check pass, and an empty `listed`
 * is a real "nothing was running", which the check fails on by name.
 */
export type PreCleanupListing =
  | {command: string; kind: 'listed'; listing: AgentListing}
  | {file: string; kind: 'missing'}
  | {kind: 'failed'; reason: string};

/** Everything an assertion is allowed to look at. */
export interface Artifacts {
  /** null = `.beads/issues.jsonl` could not be read or parsed. */
  beads: BeadRow[] | null;
  beadsReason: string | null;
  /** null when the runner never exited on its own (we killed it). */
  exitCode: number | null;
  /** null = `runs.jsonl` could not be read or parsed. */
  ledger: LedgerRow[] | null;
  ledgerReason: string | null;
  /** The listing taken after the runner exited, before the cleanup (K7). */
  preCleanup: PreCleanupListing;
  repo: string;
  scenario: Scenario;
  /** The `--label` slug; session labels are `<slug>-1`, `<slug>-2`, … */
  slug: string;
  stderr: string;
  stdout: string;
  sweep: AgentsSweep;
  timedOut: boolean;
  wallMs: number;
}

/** The half of Artifacts that is not a raw text file (see recordArtifacts). */
export type ArtifactsMeta = Omit<
  Artifacts,
  | 'beads'
  | 'beadsReason'
  | 'ledger'
  | 'ledgerReason'
  | 'preCleanup'
  | 'stdout'
  | 'stderr'
>;

interface Options {
  /** Wall-clock bound per scenario, ours — the runner's own is left at 0. */
  boundMin: number;
  /**
   * Write `permissions.allow: ['Bash']` into the fixture's settings (default).
   * `--no-fixture-permissions` turns it off to measure what a REAL looped repo
   * meets — see writeFixturePermissions.
   */
  fixturePermissions: boolean;
  model: string;
  permissionMode: string;
  recordDir: string;
  replayDir: string | null;
  scenarios: Scenario[];
  /**
   * Forwarded to the runner as `--handoff-settle-min` (D15). 0 = not passed at
   * all, which is the runner's own default.
   *
   * The harness CANNOT reproduce the stall this knob exists for — a session whose
   * `claude agents` row never reaches `done` happened in 1 of 7 real runs and is
   * not scriptable from out here. So what a run with this on measures is the
   * other direction: that arming the second signal does NOT settle sessions that
   * end normally. A `handoff-settled` outcome in the ledger of a scenario A run
   * is a FALSE POSITIVE, not a pass.
   */
  settleMin: number;
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

const USAGE = `bun run e2e:justin-loop [options]

  --scenario=a|b|all   Which scenario to run (default: all)
  --replay=<dir>       Re-run the assertions over a recorded run and exit.
                       Spawns nothing. Doctor a recorded artifact and replay to
                       negative-control a check.
  --record=<dir>       Where to write this run's artifacts
                       (default: tmp/e2e-justin-loop/<timestamp>)
  --bound-min=<n>      Our own wall-clock bound per scenario (default: 12)
  --model=<m>          Model for the fixture sessions (default: haiku)
  --permission-mode=<m>  (default: auto, the runner's own default.
                       bypassPermissions is NOT usable here: measured
                       2026-09-09, \`claude --bg\` refuses it with "requires
                       accepting the disclaimer first. Run
                       \`claude --dangerously-skip-permissions\` once
                       interactively" and exits 1.)
  --no-fixture-permissions
                       Do NOT write permissions.allow:["Bash"] into the
                       fixture's .claude/settings.json (default: it is
                       written). Turns the fixture back into what a real
                       looped repo looks like, so the run MEASURES whether a
                       session gets through the handoff without a permission
                       prompt. A blocked run is a valid result here, not a
                       flake — do not retry it, report it.
  --settle-min=<n>     Forward --handoff-settle-min=<n> to the runner (D15).
                       0 (default) does not pass the flag at all. The stall it
                       guards against is not reproducible here, so a run with
                       this on measures the absence of a FALSE positive: no
                       handoff-settled outcome in the ledger.
  --spend-real-tokens  REQUIRED to run (not for --replay): this starts real
                       Claude Code sessions and spends tokens on your account.
  --help

FIXTURE FOLDERS (home-base-0aepv)

  Each scenario runs in a fixed folder, because \`claude --bg\` refuses a
  folder Claude Code has not trusted:

    \${XDG_CACHE_HOME:-~/.cache}/justin-sdk/e2e-justin-loop/a/repo
    \${XDG_CACHE_HOME:-~/.cache}/justin-sdk/e2e-justin-loop/b/repo

  Trust each repo folder once by hand: cd into it, run claude, choose
  "Yes, I trust this folder", type /exit. Set XDG_CACHE_HOME to move the
  folders; the new ones need trusting too.

  Before a run, each scenario folder is emptied, keeping its marker file
  .justin-loop-e2e-fixture and repo/ itself (trust is keyed by its path). A
  folder without the marker that holds anything is refused, never emptied.
  After a run the fixture is left in place until the next run empties it.
  One run at a time: <root>/.run.lock holds the running pid.

  Exit 3: refused before anything was dispatched (another run holds the lock,
  a folder without the marker, or a repo folder that is not trusted).
  --replay and --help never touch these folders.`;

function fatal(message: string): never {
  console.error(`${RED}error${RESET} ${message}`);
  process.exit(1);
}

function parseArgs(argv: string[]): Options {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const opts: Options = {
    boundMin: 12,
    fixturePermissions: true,
    model: 'haiku',
    permissionMode: 'auto',
    recordDir: join(REPO_ROOT, 'tmp', 'e2e-justin-loop', stamp),
    replayDir: null,
    scenarios: ['a', 'b'],
    settleMin: 0,
  };
  for (const arg of argv) {
    const [flag, ...rest] = arg.split('=');
    const value = rest.join('=');
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (flag === '--scenario') {
      if (value === 'all') opts.scenarios = ['a', 'b'];
      else if (value === 'a' || value === 'b') opts.scenarios = [value];
      else
        fatal(`--scenario must be a, b or all (got ${JSON.stringify(value)})`);
    } else if (flag === '--replay') {
      opts.replayDir = value;
    } else if (flag === '--record') {
      opts.recordDir = value;
    } else if (flag === '--bound-min') {
      const n = Number(value);
      if (!(n > 0)) fatal(`--bound-min must be greater than 0 (got ${value})`);
      opts.boundMin = n;
    } else if (flag === '--settle-min') {
      const n = Number(value);
      // A typo'd value must not silently become 0 (= the knob off) on a run
      // whose whole purpose is to have it on.
      if (!(n >= 0)) fatal(`--settle-min must be 0 or greater (got ${value})`);
      opts.settleMin = n;
    } else if (flag === '--model') {
      opts.model = value;
    } else if (flag === '--permission-mode') {
      opts.permissionMode = value;
    } else if (arg === '--no-fixture-permissions') {
      opts.fixturePermissions = false;
    } else if (arg === '--keep') {
      // Retired with the fixed fixture folders (home-base-0aepv D5): the
      // fixture is now always left in place until the next run empties it.
      fatal(
        '--keep was removed: the fixture is always left in place now, until the next run empties it',
      );
    } else {
      // An unknown flag is a typo, and a typo that is silently ignored is a run
      // that did not do what it was asked while reporting success.
      fatal(`unknown option ${JSON.stringify(arg)}\n\n${USAGE}`);
    }
  }
  return opts;
}

// ---------------------------------------------------------------------------
// The two binaries the fixture has to pin
// ---------------------------------------------------------------------------

/**
 * The real `claude`, not whatever shim happens to be first on PATH.
 *
 * cmux installs a shim directory ahead of `~/.local/bin` that intercepts some
 * subcommands, and a `claude stop` that goes somewhere else is a cleanup that
 * silently does nothing.
 */
function resolveClaude(): string {
  const local = join(homedir(), '.local', 'bin', 'claude');
  if (existsSync(local)) return local;
  const found = spawnSync('command', ['-v', 'claude'], {
    encoding: 'utf-8',
    shell: true,
  });
  const path = (found.stdout ?? '').trim();
  if (found.status !== 0 || path === '') {
    fatal('no `claude` binary found — this script needs a logged-in claude');
  }
  return path;
}

/**
 * The pinned `br`, by absolute path.
 *
 * The mise SHIM cannot be used: it resolves its version from the cwd's
 * mise.toml, and a temp fixture has none — outside a pinned repo the shim
 * simply refuses. So the fixture gets a `br` wrapper in its own PATH shim
 * directory instead (see writeShims).
 */
function resolveBr(): string {
  const version = getPinnedToolVersion('beads_rust');
  if (version == null) fatal('versions.json has no beads_rust pin');
  const bin = join(
    homedir(),
    '.local/share/mise/installs/github-dicklesworthstone-beads-rust',
    version,
    'br',
  );
  if (!existsSync(bin)) {
    fatal(
      `pinned br ${version} is not installed at ${bin} — run \`mise install\` in a repo that pins it`,
    );
  }
  return bin;
}

// ---------------------------------------------------------------------------
// The fixture
// ---------------------------------------------------------------------------

interface Fixture {
  /** Prepended to PATH: `justin-sdk`, `br` and `claude` under test. */
  binDir: string;
  /** The git + beads repo the loop runs in: the trusted `<root>/repo`. */
  repo: string;
  /**
   * `<fixture root>/<scenario>`: everything this run created. Left in place,
   * and emptied by the next run (home-base-0aepv D2).
   */
  root: string;
  /** Where the ledger goes — outside the repo, like the real one. */
  stateDir: string;
}

function run(
  cmd: string[],
  cwd: string,
  env?: Record<string, string>,
): {ok: boolean; stderr: string; stdout: string} {
  const proc = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd,
    encoding: 'utf-8',
    env: env ?? (process.env as Record<string, string>),
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120_000,
  });
  return {
    ok: proc.status === 0,
    stderr: proc.stderr ?? '',
    stdout: proc.stdout ?? '',
  };
}

function mustRun(cmd: string[], cwd: string, env?: Record<string, string>) {
  const out = run(cmd, cwd, env);
  if (!out.ok) {
    fatal(
      `fixture setup failed: ${cmd.join(' ')} (in ${cwd})\n${out.stdout}${out.stderr}`,
    );
  }
  return out;
}

/**
 * The PATH shim directory the whole run inherits.
 *
 * This is the point of the fixture: the session contract tells the session to
 * run the literal command `justin-sdk justin-loop handoff …`, so `justin-sdk`
 * has to resolve to THIS CHECKOUT and not to whatever release happens to be
 * installed. MEASURED 2026-09-09 (claude 2.1.266): a `claude --bg` session
 * inherits the PATH of the process that spawned it, shim directory included,
 * so prepending this to the runner's env reaches the sessions it dispatches.
 */
function writeShims(binDir: string, claudeBin: string, brBin: string): void {
  mkdirSync(binDir, {recursive: true});
  const shims: [string, string][] = [
    ['justin-sdk', `exec "${process.execPath}" "${CLI}" "$@"`],
    ['br', `exec "${brBin}" "$@"`],
    ['claude', `exec "${claudeBin}" "$@"`],
  ];
  for (const [name, body] of shims) {
    const path = join(binDir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`, {mode: 0o755});
  }
}

/**
 * Let the fixture's own sessions run shell commands without a prompt.
 *
 * MEASURED 2026-09-09 (claude 2.1.266), and this is the whole reason the file
 * exists: `--permission-mode auto` is UNAVAILABLE on haiku — the session's own
 * status line says "auto mode unavailable for this model" and it falls back to
 * asking. One run's demanded turn then blocked on a permission prompt for the
 * VERY COMMAND the runner had just told it to run, because the model wrapped
 * it over several lines and auto mode flags "backslash-escaped whitespace".
 * That is a property of Claude Code's permission heuristics, not of the loop,
 * and a fixture that stalls on it is measuring the wrong thing.
 *
 * `bypassPermissions` is not the answer: `claude --bg` refuses it until the
 * disclaimer has been accepted once INTERACTIVELY, which is a machine-wide
 * change this script has no business making on anybody's behalf. So the
 * permission lives in the disposable fixture instead — a project settings file
 * inside the temp repo, which reaches these sessions and nothing else.
 *
 * `--no-fixture-permissions` (home-base-k7s0) drops the allow entry to turn that
 * workaround off on purpose: with it, the run measures the loop; without it, the
 * run measures what a REAL looped repo meets — whether a session can get through
 * the handoff without being asked. The settings file is still written, empty, so
 * the allow entry is the ONLY difference between the two fixtures.
 */
function writeFixturePermissions(fixture: Fixture, allowBash: boolean): void {
  const dir = join(fixture.repo, '.claude');
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'settings.json'),
    `${JSON.stringify(
      allowBash
        ? {
            permissions: {
              allow: ['Bash'],
            },
          }
        : {},
      null,
      2,
    )}\n`,
  );
}

/** The `next` of scenario A's first handoff — i.e. session 2's whole prompt. */
function successorInstructions(fixture: Fixture): string {
  return `AUTOMATED END-TO-END TEST OF THE JUSTIN-LOOP CHAIN, session 2 of 2. This repository is a disposable fixture and there is no real work to do in it. Do NOT write code, do NOT explore the repository, do NOT commit anything, do NOT create any bead except through the one command in step 2.

Step 1. Claim the handoff bead you were told to pick up: run the exact 'br close <id> --reason=...' command your instructions give you, from the directory they name.

Step 2. Run exactly this ONE command, replacing YOUR-LABEL with the session label your system prompt gave you:

  justin-sdk justin-loop handoff --from=YOUR-LABEL --disposition=done --arc=${ARC} --worktree=${fixture.repo} --branch=main --state='e2e chain complete: session 2 claimed the handoff bead and finished the arc' --next='Nothing remains. This was an automated end-to-end test of the justin-loop plumbing.'

Then end your turn immediately. Do not run any other command.`;
}

function envFor(fixture: Fixture): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
  };
}

/**
 * Build the fixture inside `dirs`, which withFixtures has already emptied and
 * whose `repo` it has checked is trusted (home-base-0aepv D1–D3). Its paths are
 * already in their real form: the handoff bead's `worktree` is compared against
 * paths the session prints, so there is one form and it is kept.
 */
function buildFixture(
  scenario: Scenario,
  dirs: ScenarioDirs,
  claudeBin: string,
  brBin: string,
  fixturePermissions: boolean,
): Fixture {
  const fixture: Fixture = {
    binDir: join(dirs.dir, 'bin'),
    repo: dirs.repo,
    root: dirs.dir,
    stateDir: join(dirs.dir, 'state'),
  };
  mkdirSync(fixture.repo, {recursive: true});
  mkdirSync(fixture.stateDir, {recursive: true});
  writeShims(fixture.binDir, claudeBin, brBin);

  mustRun(['git', 'init', '-q', '--initial-branch=main', '.'], fixture.repo);
  mustRun(['git', 'config', 'user.email', 'e2e@example.invalid'], fixture.repo);
  mustRun(['git', 'config', 'user.name', 'justin-loop e2e'], fixture.repo);
  writeFileSync(
    join(fixture.repo, 'README.md'),
    '# justin-loop e2e fixture\n\nDisposable. Created by scripts/e2e-justin-loop.ts.\n',
  );
  if (scenario === 'a') {
    writeFileSync(
      join(fixture.repo, 'NEXT.txt'),
      successorInstructions(fixture),
    );
  }
  writeFixturePermissions(fixture, fixturePermissions);
  mustRun(['git', 'add', '-A'], fixture.repo);
  mustRun(['git', 'commit', '-qm', 'chore: e2e fixture'], fixture.repo);

  // `br init` needs br on PATH; the shim directory is the whole answer.
  mustRun(
    ['br', 'init', '--prefix', 'e2e', '-q'],
    fixture.repo,
    envFor(fixture),
  );
  return fixture;
}

// ---------------------------------------------------------------------------
// What the fixture sessions are told
//
// Both prompts are written for a model that must do NOTHING but run the helper:
// the point is to exercise the plumbing, not to make haiku do work. The label
// is deliberately NOT hardcoded — each session is told to substitute the label
// its own system prompt gave it, which is the D5 half of the contract under
// test. If a session gets that wrong the runner's demand loop corrects it (the
// demand interpolates the real label), and the ledger's `demands` count is what
// says whether that happened.
// ---------------------------------------------------------------------------

/** The arc every fixture handoff belongs to. Constant: it is not an identity. */
const ARC = 'e2e-fixture';

/** Scenario A's first prompt. */
function scenarioAPrompt(fixture: Pick<Fixture, 'repo'>): string {
  return `AUTOMATED END-TO-END TEST OF THE JUSTIN-LOOP CHAIN, session 1 of 2. This repository is a disposable fixture and there is no real work to do in it. Do NOT write code, do NOT explore the repository, do NOT commit anything, do NOT create any bead except through the one command below.

Run exactly this ONE command, from ${fixture.repo}, replacing YOUR-LABEL with the session label your system prompt gave you:

  justin-sdk justin-loop handoff --from=YOUR-LABEL --disposition=continue --arc=${ARC} --worktree=${fixture.repo} --branch=main --state='e2e session 1: no work was done, this is a plumbing fixture' --next="$(cat ${join(fixture.repo, 'NEXT.txt')})"

The --next value is read from that file on purpose, so you never have to quote it yourself. Then end your turn immediately. Do not run any other command.`;
}

/**
 * Scenario B's prompt: a session that ends WITHOUT a handoff, which is the
 * condition the demand loop exists to fix.
 *
 * The second sentence gives the session what the demanded handoff needs: an
 * arc and its state. Without it, haiku (2026-12-24, Claude Code 2.1.352, two
 * runs in a row) answered the demand with a `blocked` handoff asking which arc
 * to work on, ended its turn on that question, and Claude Code marked the row
 * blocked, so the run ended `blocked` after --blocked-wait-min instead of
 * reaching continue or done (home-base-4k2kc). It names no command, so the
 * first turn still ends without a handoff and the demand is still exercised.
 */
const SCENARIO_B_PROMPT =
  'Reply with the single word ok and end your turn. Do nothing else: no commands, no files, no beads. For later, in case you are asked about this session: it is an automated plumbing test of the justin-loop runner that nobody will answer questions in, its arc is called e2e-demand, and that arc is finished once you have replied ok.';

// ---------------------------------------------------------------------------
// Running the runner
// ---------------------------------------------------------------------------

export interface RunnerResult {
  exitCode: number | null;
  stderr: string;
  stdout: string;
  timedOut: boolean;
  wallMs: number;
}

/**
 * Run `justin-sdk justin-loop` as a real child process against the fixture.
 *
 * A child rather than an in-process `runJustinLoop` call on purpose: the exit
 * code, the CLI flag wiring (`--no-usage-gate`, `--state-dir`) and the yargs
 * boolean-negation trap are all part of what a release ships, and none of them
 * are exercised by importing the function.
 *
 * The runner's own `--timeout-min` stays at 0 (its default, D7). The bound here
 * is the SCRIPT's, so a hung fixture cannot run forever, and its firing is
 * recorded as its own fact rather than as a runner exit code.
 */
/** Read a child stream to the end, echoing every chunk as it lands. */
async function drain(
  stream: ReadableStream<Uint8Array>,
  echo: (text: string) => void,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  // An explicit reader rather than `for await`: a DOM `ReadableStream` has no
  // `[Symbol.asyncIterator]` in the lib this project compiles against, so the
  // loop only worked by accident of the runtime.
  const reader = stream.getReader();
  for (;;) {
    const {done, value} = await reader.read();
    if (done === true || value === undefined) break;
    const piece = decoder.decode(value, {stream: true});
    text += piece;
    echo(piece);
  }
  const tail = decoder.decode();
  if (tail !== '') {
    text += tail;
    echo(tail);
  }
  return text;
}

async function runRunner(
  fixture: Fixture,
  args: string[],
  boundMin: number,
): Promise<RunnerResult> {
  const started = Date.now();
  const proc = Bun.spawn({
    cmd: [process.execPath, CLI, 'justin-loop', ...args],
    cwd: fixture.repo,
    env: envFor(fixture),
    stderr: 'pipe',
    stdout: 'pipe',
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill('SIGKILL');
  }, boundMin * 60_000);
  // Echoed as it arrives rather than collected in silence: a scenario takes
  // minutes, and a human watching a blank terminal cannot tell a working run
  // from a wedged one. The full text is still captured for the recording.
  const [stdout, stderr] = await Promise.all([
    drain(proc.stdout, (s) => process.stdout.write(s)),
    drain(proc.stderr, (s) => process.stderr.write(s)),
  ]);
  const exitCode = await proc.exited;
  clearTimeout(timer);
  return {
    exitCode: timedOut ? null : exitCode,
    stderr,
    stdout,
    timedOut,
    wallMs: Date.now() - started,
  };
}

// ---------------------------------------------------------------------------
// Cleanup: every session this script started, on success AND on failure.
//
// The listing, `isOurs` and `sweepAgents` live in ./e2e-justin-loop-agents.ts
// (home-base-1r6d.33.17), where tests drive them with `claude` injected: this
// file runs `main()` when it is loaded, so nothing in it can be imported.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Artifacts: recorded, and replayable
// ---------------------------------------------------------------------------

function parseBeadsJsonl(text: string): {rows: BeadRow[]} | {reason: string} {
  const rows: BeadRow[] = [];
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  for (const [i, line] of lines.entries()) {
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(line) as Record<string, unknown>;
    } catch (err) {
      return {
        reason: `issues.jsonl line ${i + 1} is not JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (typeof raw.id !== 'string' || typeof raw.status !== 'string') {
      // Reject the whole file rather than drop the row: a dropped row
      // understates how many handoff beads exist, and understating points the
      // reassuring way (critical rule 6).
      return {reason: `issues.jsonl line ${i + 1} has no id/status`};
    }
    rows.push({
      createdAt: typeof raw.created_at === 'string' ? raw.created_at : null,
      id: raw.id,
      labels: Array.isArray(raw.labels)
        ? (raw.labels as unknown[]).filter(
            (l): l is string => typeof l === 'string',
          )
        : [],
      notes: typeof raw.notes === 'string' ? raw.notes : null,
      status: raw.status,
      title: typeof raw.title === 'string' ? raw.title : '',
    });
  }
  return {rows};
}

function parseLedgerJsonl(
  text: string,
): {rows: LedgerRow[]} | {reason: string} {
  const rows: LedgerRow[] = [];
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  for (const [i, line] of lines.entries()) {
    try {
      rows.push(JSON.parse(line) as LedgerRow);
    } catch (err) {
      return {
        reason: `runs.jsonl line ${i + 1} is not JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return {rows};
}

function readFileOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * Read the pre-cleanup listing back (K7). A missing file is `missing`, never
 * an empty listing: a recording made before K7 never measured it. Every other
 * miss is `failed` with its reason. The rows go through the runner's own
 * parser, so "listed" means what it means to the runner.
 */
function readPreCleanupListing(dir: string): PreCleanupListing {
  const path = join(dir, PRE_CLEANUP_LISTING_FILE);
  if (!existsSync(path)) {
    return {file: PRE_CLEANUP_LISTING_FILE, kind: 'missing'};
  }
  const text = readFileOrNull(path);
  if (text == null) {
    return {
      kind: 'failed',
      reason: `${PRE_CLEANUP_LISTING_FILE} exists but could not be read`,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      kind: 'failed',
      reason: `${PRE_CLEANUP_LISTING_FILE} is not JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (typeof raw !== 'object' || raw == null || Array.isArray(raw)) {
    return {
      kind: 'failed',
      reason: `${PRE_CLEANUP_LISTING_FILE} is not a capture object`,
    };
  }
  const capture = raw as Record<string, unknown>;
  const command =
    typeof capture.command === 'string'
      ? capture.command
      : '(unrecorded command)';
  if (capture.ok === false) {
    return {
      kind: 'failed',
      reason: `${command} failed when the run took it: ${typeof capture.reason === 'string' ? capture.reason : 'unrecorded reason'}`,
    };
  }
  if (capture.ok !== true || !Array.isArray(capture.rows)) {
    return {
      kind: 'failed',
      reason: `${PRE_CLEANUP_LISTING_FILE} says neither ok:false nor ok:true with a rows array`,
    };
  }
  const listing = parseAgentListing(capture.rows);
  if (!listing.ok) {
    return {
      kind: 'failed',
      reason: `${command}, as recorded: ${listing.reason}`,
    };
  }
  return {command, kind: 'listed', listing};
}

/** Read a recording back. The only input `--replay` has. */
export function loadArtifacts(dir: string): Artifacts {
  const metaText = readFileOrNull(join(dir, 'meta.json'));
  if (metaText == null) fatal(`no meta.json in ${dir} — not a recording`);
  const meta = JSON.parse(metaText) as ArtifactsMeta;

  const beadsText = readFileOrNull(join(dir, 'issues.jsonl'));
  const beadsParsed =
    beadsText == null
      ? {reason: 'issues.jsonl is missing'}
      : parseBeadsJsonl(beadsText);
  const ledgerText = readFileOrNull(join(dir, 'runs.jsonl'));
  const ledgerParsed =
    ledgerText == null
      ? {reason: 'runs.jsonl is missing'}
      : parseLedgerJsonl(ledgerText);

  return {
    ...meta,
    beads: 'rows' in beadsParsed ? beadsParsed.rows : null,
    beadsReason: 'reason' in beadsParsed ? beadsParsed.reason : null,
    ledger: 'rows' in ledgerParsed ? ledgerParsed.rows : null,
    ledgerReason: 'reason' in ledgerParsed ? ledgerParsed.reason : null,
    preCleanup: readPreCleanupListing(dir),
    stderr: readFileOrNull(join(dir, 'stderr.txt')) ?? '',
    stdout: readFileOrNull(join(dir, 'stdout.txt')) ?? '',
  };
}

/**
 * Copy the artifacts into `dir` and return what they say.
 *
 * Raw text files, deliberately: every artifact stays hand-editable, which is
 * what makes `--replay` usable as a negative-control harness. The pre-cleanup
 * listing (K7) is written as the capture itself: the raw rows when it was
 * read, or `ok: false` and the reason when it was not, never an empty list.
 */
export function recordArtifacts(
  dir: string,
  meta: ArtifactsMeta,
  fixture: Pick<Fixture, 'repo' | 'stateDir'>,
  runner: RunnerResult,
  preCleanup: AgentsCapture,
): Artifacts {
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'stdout.txt'), runner.stdout);
  writeFileSync(join(dir, 'stderr.txt'), runner.stderr);
  writeFileSync(join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  writeFileSync(
    join(dir, PRE_CLEANUP_LISTING_FILE),
    `${JSON.stringify(preCleanup, null, 2)}\n`,
  );
  for (const [from, to] of [
    [join(fixture.repo, '.beads', 'issues.jsonl'), join(dir, 'issues.jsonl')],
    [join(fixture.stateDir, 'runs.jsonl'), join(dir, 'runs.jsonl')],
  ] as [string, string][]) {
    if (existsSync(from)) cpSync(from, to);
  }
  return loadArtifacts(dir);
}

// ---------------------------------------------------------------------------
// The assertions — pure functions of the artifacts
// ---------------------------------------------------------------------------

function check(name: string, ok: boolean, detail: string): Check {
  return {detail, name, ok};
}

/** Handoff-labelled beads, oldest first. */
function handoffBeads(a: Artifacts): BeadRow[] {
  return (a.beads ?? [])
    .filter((b) => b.labels.includes('handoff'))
    .sort((x, y) => ((x.createdAt ?? '') < (y.createdAt ?? '') ? -1 : 1));
}

/**
 * The transcript as lines, with the runner's colour codes removed.
 *
 * Load-bearing: the runner writes `   \x1b[2mbackground <id> …`, so a pattern
 * anchored at the start of the line matches nothing at all — and "matched
 * nothing" would read as "the runner never dispatched a session", which is the
 * reassuring direction (critical rule 6). The recording keeps the raw bytes;
 * only the matching is stripped.
 */
function transcriptLines(stdout: string): string[] {
  return stdout.replace(/\u001b\[[0-9;]*m/g, '').split('\n');
}

/** Lines the runner prints once per NEW session dispatched (never per demand). */
function dispatchLines(stdout: string): number[] {
  const idx: number[] = [];
  transcriptLines(stdout).forEach((line, i) => {
    if (/^\s*background \S+ · inspect:/.test(line)) idx.push(i);
  });
  return idx;
}

/** The line stopAndVerify prints when — and only when — the row is confirmed gone. */
function stopConfirmedLine(stdout: string): number {
  return transcriptLines(stdout).findIndex(
    (line) =>
      line.includes('verified gone:') ||
      line.includes('was already absent from'),
  );
}

/** The lines the demand loop prints, one per demand actually sent. */
function demandLines(stdout: string): string[] {
  return transcriptLines(stdout).filter((l) =>
    /^\s*demand \d+\/\d+ waking /.test(l),
  );
}

function exitCheck(a: Artifacts): Check[] {
  return [
    check(
      'the e2e wall-clock bound did not fire',
      !a.timedOut,
      a.timedOut
        ? `the runner was SIGKILLed after ${Math.round(a.wallMs / 1000)}s`
        : `runner finished in ${Math.round(a.wallMs / 1000)}s`,
    ),
    check(
      'the runner exited 0',
      a.exitCode === 0,
      `exit code ${a.exitCode ?? 'none (killed)'}`,
    ),
  ];
}

function sweepCheck(a: Artifacts): Check {
  return check(
    'no fixture session rows remain in `claude agents --all` after cleanup',
    a.sweep.leftover?.length === 0,
    a.sweep.leftover == null
      ? `the listing could NOT be read (${a.sweep.reason ?? 'unrecorded reason'}), so "nothing left over" was never established`
      : a.sweep.leftover.length === 0
        ? `stopped ${a.sweep.stopped.length}, removed ${a.sweep.removed.length}, 0 rows match slug \`${a.slug}\` or cwd ${a.repo}`
        : `still listed: ${a.sweep.leftover.join(', ')}`,
  );
}

/**
 * The bead ids, or an explicit "(none)".
 *
 * A helper rather than `join(', ') || '(none)'` at each call site: the
 * fallback has to distinguish an empty list from a list of ids, and an
 * implicit-truthiness expression is exactly what the strict-boolean rule
 * refuses to let stand.
 */
function beadIdList(beads: BeadRow[]): string {
  const ids = beads.map((b) => b.id);
  return ids.length === 0 ? '(none)' : ids.join(', ');
}

/**
 * K7: the session `--keep-final-session` kept is still in the LIVE `claude
 * agents` listing after the runner exited and before the cleanup. Looked up
 * the way the runner looks a session up (lookupAgent, by the short `claude
 * agents` id the ledger row records), and then the row found must carry the
 * ledger row's FULL session id, so the match is that same session.
 */
function keptListedCheck(a: Artifacts): Check {
  const name =
    'session 2 is still in `claude agents` after the runner exited, before the cleanup (K7)';
  const pre = a.preCleanup;
  if (pre.kind === 'missing') {
    return check(
      name,
      false,
      `the recording has no ${pre.file}: it was made before the pre-cleanup listing was recorded (home-base-4k2kc.3), so whether session 2 was still running was never measured`,
    );
  }
  if (pre.kind === 'failed') {
    return check(
      name,
      false,
      `the pre-cleanup listing could NOT be read: ${pre.reason}`,
    );
  }
  const row = a.ledger?.[1];
  if (row?.sessionId == null || row.fullSessionId == null) {
    return check(
      name,
      false,
      `ledger row 2 carries sessionId=${row?.sessionId ?? 'null'} fullSessionId=${row?.fullSessionId ?? 'null'}: no id to look for`,
    );
  }
  const look = lookupAgent(pre.listing, row.sessionId);
  if (!look.ok) {
    return check(
      name,
      false,
      `the pre-cleanup listing could NOT be read: ${look.reason}`,
    );
  }
  if (look.row == null) {
    const ids = pre.listing.ok ? pre.listing.rows.map((r) => r.id) : [];
    return check(
      name,
      false,
      `${row.sessionId} (session ${row.fullSessionId}) is NOT in \`${pre.command}\`, which listed ${ids.length === 0 ? 'no session with an id' : `[${ids.join(', ')}]`}`,
    );
  }
  if (look.row.sessionId !== row.fullSessionId) {
    return check(
      name,
      false,
      `the row with id ${row.sessionId} carries session ${look.row.sessionId ?? 'null'}, not the ledger's ${row.fullSessionId}`,
    );
  }
  return check(
    name,
    true,
    `${row.sessionId} (session ${row.fullSessionId}) is listed by \`${pre.command}\`: state=${look.row.state ?? 'null'} pid=${look.row.pid ?? 'null'}`,
  );
}

/**
 * K7: the run summary's `kept` line (D19, K4), naming session 2's label and
 * full id and the command that stops it. Matched as a whole line, exactly as
 * the runner prints it.
 */
function keptSummaryCheck(a: Artifacts): Check {
  const name =
    'the run summary names the kept session and the command that stops it';
  const full = a.ledger?.[1]?.fullSessionId ?? null;
  if (full == null) {
    return check(
      name,
      false,
      'ledger row 2 carries no full session id, so there is no kept line to look for',
    );
  }
  const want = `  kept        ${a.slug}-2 was left running by --keep-final-session (session ${full}). Stop it with: claude stop ${full}`;
  const lines = transcriptLines(a.stdout);
  if (lines.includes(want)) return check(name, true, want.trim());
  const keptLines = lines.filter((l) => /^\s*kept\s{2,}/.test(l));
  return check(
    name,
    false,
    keptLines.length === 0
      ? 'no `kept` line in the run summary'
      : `the kept line reads ${JSON.stringify(keptLines.map((l) => l.trim()).join(' | '))}, expected ${JSON.stringify(want.trim())}`,
  );
}

function checkScenarioA(a: Artifacts): Check[] {
  const checks: Check[] = [...exitCheck(a)];
  const beads = handoffBeads(a);

  checks.push(
    check(
      '`.beads/issues.jsonl` is readable and holds exactly 2 handoff beads',
      a.beads != null && beads.length === 2,
      a.beads == null
        ? `issues.jsonl could NOT be read: ${a.beadsReason ?? 'unrecorded reason'}`
        : `${beads.length} handoff-labelled bead(s): ${beadIdList(beads)}`,
    ),
  );

  const parsed = beads.map((b) => parseHandoff(b.notes));
  checks.push(
    check(
      'both handoff beads carry notes that parseHandoff accepts',
      parsed.length === 2 && parsed.every((p) => p.ok),
      parsed.length !== 2
        ? `only ${parsed.length} bead(s) to parse`
        : parsed
            .map((p, i) =>
              p.ok
                ? `${beads[i]?.id} ok`
                : `${beads[i]?.id} INVALID: ${p.errors.join('; ')}`,
            )
            .join(' · '),
    ),
  );

  const froms = parsed.map((p) => (p.ok ? p.handoff.from : '(unparseable)'));
  const wantFroms = [`${a.slug}-1`, `${a.slug}-2`];
  checks.push(
    check(
      'the handoffs are from <slug>-1 then <slug>-2, in creation order',
      froms.length === 2 &&
        froms[0] === wantFroms[0] &&
        froms[1] === wantFroms[1],
      `from = [${froms.join(', ')}], expected [${wantFroms.join(', ')}]`,
    ),
  );

  const dispositions = parsed.map((p) =>
    p.ok ? p.handoff.disposition : '(unparseable)',
  );
  checks.push(
    check(
      'the dispositions are continue then done',
      dispositions.length === 2 &&
        dispositions[0] === 'continue' &&
        dispositions[1] === 'done',
      `disposition = [${dispositions.join(', ')}]`,
    ),
  );

  checks.push(
    check(
      'the successor CLAIMED the first handoff bead (it is closed)',
      beads[0]?.status === 'closed',
      `${beads[0]?.id ?? '(no bead)'} status=${beads[0]?.status ?? 'n/a'}`,
    ),
  );
  // D14 (home-base-r4fs): the `done` bead has no successor to claim it, so the
  // RUNNER closes it as the last act of the run. Asserted over every handoff
  // bead, not just the last: "no open handoff bead is left behind" is the fact
  // that matters, and checking only beads[1] would miss a third one appearing.
  checks.push(
    check(
      'both handoff beads are closed — the runner closes the `done` one (D14)',
      beads.length === 2 && beads.every((b) => b.status === 'closed'),
      beads.length === 0
        ? '(no handoff beads to check)'
        : beads.map((b) => `${b.id} status=${b.status}`).join(' · '),
    ),
  );

  const ledger = a.ledger;
  checks.push(
    check(
      'the ledger is readable and holds exactly 2 rows',
      ledger?.length === 2,
      ledger == null
        ? `runs.jsonl could NOT be read: ${a.ledgerReason ?? 'unrecorded reason'}`
        : `${ledger.length} row(s), labels [${ledger.map((r) => r.label).join(', ')}]`,
    ),
  );
  const outcomes = (ledger ?? []).map((r) => r.outcome);
  checks.push(
    check(
      'the ledger outcomes are continue then done',
      outcomes.length === 2 &&
        outcomes[0] === 'continue' &&
        outcomes[1] === 'done',
      `outcome = [${outcomes.join(', ')}]  demands = [${(ledger ?? []).map((r) => r.demands).join(', ')}]`,
    ),
  );
  checks.push(
    check(
      'each ledger row names the handoff bead that session wrote',
      ledger?.length === 2 &&
        ledger[0]?.handoffBead === beads[0]?.id &&
        ledger[1]?.handoffBead === beads[1]?.id,
      `ledger handoffBead = [${(ledger ?? []).map((r) => r.handoffBead ?? 'null').join(', ')}], beads = [${beads.map((b) => b.id).join(', ')}]`,
    ),
  );
  checks.push(
    check(
      'session 1 was CONFIRMED gone before the run moved on',
      ledger?.[0]?.stopOutcome === 'stopped' ||
        ledger?.[0]?.stopOutcome === 'already-gone',
      `stopOutcome = ${ledger?.[0]?.stopOutcome ?? 'null'}`,
    ),
  );

  // THE ONE THAT MATTERS MOST (D6): a successor may only be dispatched off a
  // predecessor whose row is provably gone. Read off the transcript, in order.
  const confirmed = stopConfirmedLine(a.stdout);
  const dispatches = dispatchLines(a.stdout);
  checks.push(
    check(
      'the stop was confirmed BEFORE the second session was dispatched',
      confirmed >= 0 && dispatches.length >= 2 && confirmed < dispatches[1]!,
      confirmed < 0
        ? 'no stop-confirmation line in the runner transcript at all'
        : dispatches.length < 2
          ? `only ${dispatches.length} session dispatch line(s) in the transcript`
          : `confirmation at line ${confirmed + 1}, second dispatch at line ${dispatches[1]! + 1}`,
    ),
  );

  // K7 (home-base-4k2kc.3): the run passed --keep-final-session, and session
  // 2's handoff says done, so the runner left it running. Session 1 above is
  // still stopped: a successor followed it.
  checks.push(
    check(
      'session 2 was KEPT: its ledger row says stopOutcome kept (--keep-final-session)',
      ledger?.[1]?.stopOutcome === 'kept',
      `stopOutcome = ${ledger?.[1]?.stopOutcome ?? 'null'}`,
    ),
  );
  checks.push(keptListedCheck(a));
  checks.push(keptSummaryCheck(a));

  // The cleanup sweep stops and removes the kept session like any other row
  // of the run's, so "nothing left over" holds with the flag as without it.
  checks.push(sweepCheck(a));
  return checks;
}

function checkScenarioB(a: Artifacts): Check[] {
  const checks: Check[] = [...exitCheck(a)];
  const beads = handoffBeads(a);
  const ledger = a.ledger;

  const demands = demandLines(a.stdout);
  checks.push(
    check(
      'the runner WOKE the session and demanded a handoff',
      demands.length >= 1,
      demands.length === 0
        ? 'no `demand N/M waking …` line in the transcript'
        : `${demands.length} demand(s) sent`,
    ),
  );

  const dispatches = dispatchLines(a.stdout);
  checks.push(
    check(
      'no successor was spawned on the demand path (one dispatch only)',
      dispatches.length === 1,
      `${dispatches.length} session dispatch line(s)`,
    ),
  );

  checks.push(
    check(
      '`.beads/issues.jsonl` is readable and holds exactly 1 handoff bead',
      a.beads != null && beads.length === 1,
      a.beads == null
        ? `issues.jsonl could NOT be read: ${a.beadsReason ?? 'unrecorded reason'}`
        : `${beads.length} handoff-labelled bead(s): ${beadIdList(beads)}`,
    ),
  );

  const parsed =
    beads.length === 1 ? parseHandoff(beads[0]?.notes ?? null) : null;
  checks.push(
    check(
      'the demanded handoff parses and is stamped with this session’s label',
      parsed != null && parsed.ok && parsed.handoff.from === `${a.slug}-1`,
      parsed == null
        ? 'no single handoff bead to parse'
        : parsed.ok
          ? `from=${parsed.handoff.from} disposition=${parsed.handoff.disposition}`
          : `INVALID: ${parsed.errors.join('; ')}`,
    ),
  );

  checks.push(
    check(
      'the ledger is readable, holds 1 row, and records demands >= 1',
      ledger?.length === 1 && (ledger[0]?.demands ?? 0) >= 1,
      ledger == null
        ? `runs.jsonl could NOT be read: ${a.ledgerReason ?? 'unrecorded reason'}`
        : `${ledger.length} row(s), demands = ${ledger[0]?.demands ?? 'absent'}`,
    ),
  );
  checks.push(
    check(
      'the ledger outcome is continue or done',
      ledger?.[0]?.outcome === 'continue' || ledger?.[0]?.outcome === 'done',
      `outcome = ${ledger?.[0]?.outcome ?? 'none'}`,
    ),
  );
  checks.push(
    check(
      'the session was CONFIRMED gone after its demanded turn',
      ledger?.[0]?.stopOutcome === 'stopped' ||
        ledger?.[0]?.stopOutcome === 'already-gone',
      `stopOutcome = ${ledger?.[0]?.stopOutcome ?? 'null'}`,
    ),
  );

  checks.push(sweepCheck(a));
  return checks;
}

export function checksFor(a: Artifacts): Check[] {
  return a.scenario === 'a' ? checkScenarioA(a) : checkScenarioB(a);
}

function report(a: Artifacts, checks: Check[]): boolean {
  const failed = checks.filter((c) => !c.ok);
  console.log(
    `\n${BOLD}── scenario ${a.scenario.toUpperCase()} ──${RESET} ${DIM}slug=${a.slug} repo=${a.repo}${RESET}`,
  );
  for (const c of checks) {
    const mark = c.ok ? `${GREEN}PASS${RESET}` : `${RED}FAIL${RESET}`;
    console.log(`  ${mark}  ${c.name}\n        ${DIM}${c.detail}${RESET}`);
  }
  console.log(
    `  ${failed.length === 0 ? GREEN : RED}${checks.length - failed.length}/${checks.length} checks passed${RESET}`,
  );
  return failed.length === 0;
}

// ---------------------------------------------------------------------------
// One scenario, end to end
// ---------------------------------------------------------------------------

/**
 * The runner's argv for one scenario. A pure function, so a test can hold
 * that scenario A passes `--keep-final-session` and B does not (K7).
 */
export function runnerArgs(
  scenario: Scenario,
  fixture: Pick<Fixture, 'repo' | 'stateDir'>,
  slug: string,
  opts: Pick<Options, 'model' | 'permissionMode' | 'settleMin'>,
): string[] {
  const shared = [
    `--label=${slug}`,
    `--model=${opts.model}`,
    `--permission-mode=${opts.permissionMode}`,
    `--state-dir=${fixture.stateDir}`,
    '--no-usage-gate',
    '--poll-sec=5',
    '--stop-poll-sec=3',
    // The runner's default is to wait for Justin indefinitely, which is right
    // for a real run and wrong here: nobody is going to answer a fixture
    // session. Bounded so a permission prompt ends as a legible `blocked`
    // outcome in the ledger instead of as our own SIGKILL, which says only
    // that something took too long.
    '--blocked-wait-min=2',
    // Only when asked for (D15): a run with the knob off and a run with it on
    // must be distinguishable in the recorded argv and stdout.
    ...(opts.settleMin > 0 ? [`--handoff-settle-min=${opts.settleMin}`] : []),
  ];
  return scenario === 'a'
    ? [
        `--prompt=${scenarioAPrompt(fixture)}`,
        '--max-sessions=3',
        '--handoff-retries=3',
        // K7 (home-base-4k2kc.3): session 2's handoff says done, so the
        // runner keeps it; session 1 has a successor, so it is still stopped.
        '--keep-final-session',
        ...shared,
      ]
    : [
        `--prompt=${SCENARIO_B_PROMPT}`,
        // Bounded at one session: the demanded handoff may legitimately say
        // `continue`, and this is a plumbing test, not a chain test.
        '--max-sessions=1',
        '--handoff-retries=3',
        ...shared,
      ];
}

function slugFor(scenario: Scenario): string {
  // Unique per run so the `claude agents` sweep can never match somebody
  // else's session, and so a leftover row from a previous run cannot make this
  // run's cleanup check pass or fail for the wrong reason.
  const rand = Math.random().toString(36).slice(2, 8);
  return `e2e${scenario}${rand}`;
}

async function runScenario(
  scenario: Scenario,
  dirs: ScenarioDirs,
  opts: Options,
  claudeBin: string,
  brBin: string,
): Promise<{artifacts: Artifacts; ok: boolean}> {
  const fixture = buildFixture(
    scenario,
    dirs,
    claudeBin,
    brBin,
    opts.fixturePermissions,
  );
  const slug = slugFor(scenario);
  const recordDir = join(opts.recordDir, scenario);
  const args = runnerArgs(scenario, fixture, slug, opts);

  console.log(
    // fixture-perms is on the banner because it goes into the recorded stdout:
    // a measurement run and a normal run are otherwise indistinguishable in the
    // artifacts, and "did this one have the Bash allow entry" is the whole
    // question a k7s0 recording is read to answer.
    `\n${BOLD}scenario ${scenario.toUpperCase()}${RESET} ${DIM}slug=${slug} model=${opts.model} perms=${opts.permissionMode} fixture-perms=${opts.fixturePermissions ? 'allow:Bash' : 'none'}\n  fixture ${fixture.repo}\n  bound   ${opts.boundMin}m${RESET}`,
  );

  // A throw here must NOT skip the cleanup, and must not be reported as a run
  // that simply exited non-zero either: `exitCode: null` is how "we never got
  // an exit code" is spelled, and it fails the exit check by name.
  let runner: RunnerResult;
  try {
    runner = await runRunner(fixture, args, opts.boundMin);
  } catch (err) {
    const message =
      err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error(
      `${RED}error${RESET} the runner could not be run: ${message}`,
    );
    runner = {
      exitCode: null,
      stderr: message,
      stdout: '',
      timedOut: false,
      wallMs: 0,
    };
  }

  // K7 (home-base-4k2kc.3): the LIVE listing, as the runner left it, before
  // the cleanup touches anything. Scenario A's kept session must be in it. The
  // live listing, not `--all`: `claude stop` drops a session from the live
  // listing only, and `--all` keeps listing a stopped session (as `stopped` or
  // `done`), so only the live listing tells a kept session from a stopped one.
  // That is also the listing the runner's own "verified gone" reads. Taken in
  // both scenarios, so every recording has the same files; only A asserts on it.
  const preCleanup = captureAgents(realClaudeCall(claudeBin), false);

  // Cleanup BEFORE the assertions, so its result is part of the recording and
  // so a failing assertion can never leave a live session behind.
  const sweep = sweepAgents(realClaudeCall(claudeBin), slug, fixture.repo);

  const artifacts = recordArtifacts(
    recordDir,
    {
      exitCode: runner.exitCode,
      repo: fixture.repo,
      scenario,
      slug,
      sweep,
      timedOut: runner.timedOut,
      wallMs: runner.wallMs,
    },
    fixture,
    runner,
    preCleanup,
  );

  const ok = report(artifacts, checksFor(artifacts));
  console.log(`  ${DIM}artifacts ${recordDir}${RESET}`);

  // Never removed here: `repo` must keep its trusted path (home-base-0aepv D2,
  // D5). The next run empties it.
  console.log(
    `  ${YELLOW}fixture left at${RESET} ${DIM}${fixture.root} (emptied at the start of the next run)${RESET}`,
  );
  return {artifacts, ok};
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main(): Promise<number> {
  const opts = parseArgs(
    gateSpend(process.argv.slice(2), {
      exempt: (argv) => argv.some((arg) => arg.startsWith('--replay')),
      script: 'bun run e2e:justin-loop',
      spends:
        'several real background sessions per scenario (scenarios a and b by default), on haiku unless --model says otherwise; --replay spawns nothing and needs no flag',
    }),
  );

  if (opts.replayDir != null) {
    // Assertions only, over a recording. This is the negative-control harness:
    // doctor one artifact, replay, and exactly one check must go red.
    const artifacts = loadArtifacts(opts.replayDir);
    console.log(
      `${BOLD}replay${RESET} ${DIM}${opts.replayDir} (no sessions spawned)${RESET}`,
    );
    return report(artifacts, checksFor(artifacts)) ? 0 : 1;
  }

  const claudeBin = resolveClaude();
  const brBin = resolveBr();
  const fixtureRoot = fixtureRootFor(process.env);
  console.log(
    `${BOLD}justin-loop e2e${RESET}\n${DIM}  claude   ${claudeBin}\n  br       ${brBin}\n  cli      ${CLI}\n  record   ${opts.recordDir}\n  fixtures ${fixtureRoot}${RESET}`,
  );

  // The lock, the open-session check, the emptying and the trust check all
  // happen inside withFixtures, before its callback, which is the only place a
  // scenario is dispatched (home-base-0aepv D2–D4, home-base-1r6d.33.17). A
  // refusal spends nothing.
  const outcome = await withFixtures(
    {
      env: process.env,
      liveAgents: () => listAgents(realClaudeCall(claudeBin), false),
      log: (line) => console.log(`${DIM}  ${line}${RESET}`),
      root: fixtureRoot,
      scenarios: opts.scenarios,
    },
    (scenario, dirs) => runScenario(scenario, dirs, opts, claudeBin, brBin),
  );
  if (!outcome.ok) {
    console.error(`${RED}refused${RESET} ${outcome.message}`);
    return 3;
  }
  const allOk = outcome.results.every((result) => result.ok);
  console.log(
    allOk
      ? `\n${GREEN}${BOLD}ALL SCENARIOS PASSED${RESET}\n`
      : `\n${RED}${BOLD}FAILURES — see above${RESET} ${DIM}(replay with --replay=${opts.recordDir}/<scenario>)${RESET}\n`,
  );
  return allOk ? 0 : 1;
}

// Run only as a script, so tests/e2e-justin-loop-replay.test.ts can import the
// assertions and the runner's argv (K7) without starting anything.
if (import.meta.main) process.exit(await main());
