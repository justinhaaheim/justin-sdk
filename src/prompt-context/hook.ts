/**
 * `prompt-context hook` (UserPromptSubmit; home-base-5igc3.113.6, design D11
 * of home-base-5igc3.113): on a prompt to a mayor session, run the command the
 * repo config names, with the prompt on stdin, and pass what it prints to
 * Claude through `emitHookOutput`. Home-base names `bun run justin-sdk
 * repo-status status --from-prompt`; other repos name none.
 *
 * OFF BY DEFAULT, and off costs one small file read: the switch,
 * `{"everyMayorMessage": true}` in `$XDG_CONFIG_HOME/project-state/config.json`
 * (`~/.config/...` when unset; named after the tool this was built for), is
 * read FIRST. No file, an unreadable file or
 * any value but `true` is off, and the hook returns there, printing nothing.
 * Justin turns it on after he has seen real output (D11).
 *
 * The dispatcher runs this on EVERY prompt in every enrolled repo, so this file
 * imports node builtins only; the readers of the session bead and the output
 * helper are imported only once the switch is on. It never fails a prompt:
 * every path exits 0.
 */

import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

type Env = Record<string, string | undefined>;

export const SWITCH_KEY = 'everyMayorMessage';

/** What to run by hand when the command failed, was stopped or was cut. */
const BY_HAND = 'bun run justin-sdk repo-status status <repo>';

/** Claude Code's cap on hook output it passes to Claude. */
export const HOOK_OUTPUT_CAP = 10_000;

/**
 * The child's limit. The dispatcher stops a UserPromptSubmit handler after
 * about 25 s (hook-dispatch.ts); the command keeps its own, shorter budget and
 * says what it did not finish, so this only catches a command that hangs.
 */
export const COMMAND_TIMEOUT_MS = 23_000;

export function switchPath(env: Env): string {
  const base =
    env.XDG_CONFIG_HOME != null && env.XDG_CONFIG_HOME !== ''
      ? env.XDG_CONFIG_HOME
      : join(homedir(), '.config');
  return join(base, 'project-state', 'config.json');
}

/** The one read the off path makes. Anything but a readable `true` is off. */
export function switchOn(env: Env): boolean {
  try {
    const value = JSON.parse(readFileSync(switchPath(env), 'utf8')) as unknown;
    return (
      value != null &&
      typeof value === 'object' &&
      (value as Record<string, unknown>)[SWITCH_KEY] === true
    );
  } catch {
    return false;
  }
}

/** Cut to the hook cap, with a line naming what was cut and the full command. */
export function capOutput(text: string, fullCommand: string): string {
  if (text.length <= HOOK_OUTPUT_CAP) return text;
  const note = `\n\n[cut at ${HOOK_OUTPUT_CAP} characters: ${text.length - HOOK_OUTPUT_CAP + 200} more were not shown. Run ${fullCommand} for all of it.]`;
  return `${text.slice(0, HOOK_OUTPUT_CAP - note.length - 200)}${note}`;
}

export interface PromptContextDeps {
  emit: (text: string) => Promise<void>;
  env: Env;
  /** Is this a mayor session? Read only once the switch is on. */
  isMayor: (sessionId: string | null, prompt: string) => Promise<boolean>;
  /** The command the repo config names, or null for none. */
  repoCommand: (projectRoot: string) => string[] | null;
  run: (
    argv: readonly string[],
    input: string,
    cwd: string,
    timeoutMs: number,
  ) => Promise<{error: string | null; stdout: string; timedOut: boolean}>;
  stdin: () => string;
}

export async function runPromptContext(deps: PromptContextDeps): Promise<0> {
  if (!switchOn(deps.env)) return 0;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(deps.stdin()) as Record<string, unknown>;
  } catch {
    return 0;
  }
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : null;
  if (prompt == null || prompt.trim() === '') return 0;
  const root =
    deps.env.CLAUDE_PROJECT_DIR != null && deps.env.CLAUDE_PROJECT_DIR !== ''
      ? deps.env.CLAUDE_PROJECT_DIR
      : typeof payload.cwd === 'string'
        ? payload.cwd
        : null;
  if (root == null) return 0;
  const command = deps.repoCommand(root);
  if (command == null || command.length === 0) return 0;
  const sessionId =
    typeof payload.session_id === 'string' ? payload.session_id : null;
  if (!(await deps.isMayor(sessionId, prompt))) return 0;
  const shown = command.join(' ');
  const result = await deps.run(command, prompt, root, COMMAND_TIMEOUT_MS);
  let text = result.stdout.trim();
  if (result.timedOut) {
    text = `${text === '' ? '' : `${text}\n\n`}[${shown} was not finished in time (${COMMAND_TIMEOUT_MS / 1000} s) and was stopped. Run ${BY_HAND} for the full state.]`;
  } else if (text === '' && result.error != null) {
    text = `[${shown} failed: ${result.error.slice(0, 300)}. Run ${BY_HAND} for the full state.]`;
  }
  if (text === '') return 0;
  await deps.emit(capOutput(text, BY_HAND));
  return 0;
}

/** `componentConfig["prompt-context"].command` of the repo config, as argv. */
function readRepoCommand(projectRoot: string): string[] | null {
  try {
    const config = JSON.parse(
      readFileSync(join(projectRoot, 'justin-sdk.config.json'), 'utf8'),
    ) as {componentConfig?: Record<string, {command?: unknown} | undefined>};
    const command = config.componentConfig?.['prompt-context']?.command;
    return Array.isArray(command) &&
      command.every((part) => typeof part === 'string')
      ? command
      : null;
  } catch {
    return null;
  }
}

/** A mayor session: its first prompt is `/mayor`, or its session bead says so. */
async function realIsMayor(
  sessionId: string | null,
  prompt: string,
  env: Env,
): Promise<boolean> {
  const {isMayorFirstPrompt} = await import('../first-prompt');
  if (isMayorFirstPrompt(prompt)) return true;
  if (sessionId == null) return false;
  const {readSessionSightings, sessionBeadSighting} = await import(
    '../thread/session-index'
  );
  const {readBeadsExport} = await import('../thread/session-tree');
  const {MAYOR_ROLE_LABEL} = await import('../thread/session-bead');
  const read = readSessionSightings(sessionId, env);
  if (read.kind !== 'read') return false;
  const created = sessionBeadSighting(read.sightings);
  if (created == null) return false;
  const exported = readBeadsExport(created.beadsDir);
  if (exported.kind !== 'read') return false;
  const line = exported.text
    .split('\n')
    .find((l) => l.includes(`"id":"${created.beadId}"`));
  if (line == null) return false;
  try {
    const labels = (JSON.parse(line) as {labels?: unknown}).labels;
    return Array.isArray(labels) && labels.includes(MAYOR_ROLE_LABEL);
  } catch {
    return false;
  }
}

async function runChild(
  argv: readonly string[],
  input: string,
  cwd: string,
  timeoutMs: number,
): Promise<{error: string | null; stdout: string; timedOut: boolean}> {
  const [file, ...args] = argv;
  if (file == null) return {error: 'no command', stdout: '', timedOut: false};
  return await new Promise((resolve) => {
    let stdout = '';
    let timedOut = false;
    const child = spawn(file, args, {cwd, stdio: ['pipe', 'pipe', 'ignore']});
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({error: error.message, stdout, timedOut});
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        error: code === 0 || timedOut ? null : `exit ${code ?? 'unknown'}`,
        stdout,
        timedOut,
      });
    });
    child.stdin.on('error', () => {
      // A child that exits before reading stdin: its exit says why.
    });
    child.stdin.end(input);
  });
}

/** The hook as the dispatcher runs it. */
export async function runPromptContextHook(): Promise<0> {
  const env = process.env;
  try {
    return await runPromptContext({
      emit: async (text) => {
        const {emitHookOutput} = await import('../hook-output');
        emitHookOutput({
          event: 'UserPromptSubmit',
          forClaude: text,
          fullTextCommand: BY_HAND,
        });
      },
      env,
      isMayor: async (sessionId, prompt) =>
        await realIsMayor(sessionId, prompt, env),
      repoCommand: readRepoCommand,
      run: runChild,
      stdin: () => readFileSync(0, 'utf8'),
    });
  } catch {
    return 0;
  }
}
