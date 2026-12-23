/**
 * `worktree-salvage hook` and `hook-json`.
 *
 * THE HOOK is a Claude Code PreToolUse hook for the ExitWorktree tool. It
 * REFUSES every ExitWorktree with action "remove", whatever the worktree holds,
 * and says what to do instead: leave it with action "keep", then let
 * `worktree-retire finish` check, save and remove it (home-base-qxz04.31.7, R1).
 *
 * It judges and saves nothing, on purpose. Until 2026-12-22 it saved the changes
 * and let the removal through, which made it the gate of a second remover with a
 * copy of the checks of its own, and three reviews in a row each found a kind of
 * work it let go. DO NOT REBUILD THAT. Here is also why a removal without
 * discard_changes is refused: Claude Code then deletes ignored files in silence.
 *
 *   - action "keep", and every other tool: exit 0, no output.
 *   - action "remove", an action this file does not know, a payload that does not
 *     read or names no tool: exit 2 with the text on stderr. Claude Code blocks
 *     the tool call on exit 2 and shows that text to Claude.
 *
 * EVERY FAILURE ENDS IN EXIT 2. Claude Code's hooks reference (read 2026-12-22,
 * not tested in a session): a PreToolUse hook that is cut off, exits 1 or cannot
 * start lets the call THROUGH, unless its entry has `"onFailure": "block"`
 * (Claude Code 2.1.295 or later). So there are three layers: the subcommand
 * catches what it can and exits 2; the printed command turns any other exit of
 * the launcher into 2 (home-base-us739.9); the printed entry carries that field
 * and a short timeout. The hook starts no git and asks no remote.
 *
 * "keep" MUST PASS EVEN THEN, or a broken SDK would shut a session in its
 * worktree. So the printed command lets it through by itself, before it starts
 * anything, but only in the one spelling that Claude Code writes, "tool_input" and
 * its first key included (L13): an "action" that says keep anywhere deeper is not the
 * call's own. That text cannot come from a value in the payload, where JSON writes a
 * quote as \". Every other spelling goes to the hook, which reads the JSON.
 *
 * HOOK-JSON prints the settings entries for both forms; registering either one
 * is a human step (home-base-us739.4). The SDK never writes a settings file.
 * The user-level form runs `justin-sdk-latest` in EVERY repo, enrolled or not. It
 * does not reuse src/user-level-hook.ts's guard, whose two tests both exit 0:
 * right for session-start, wrong for a hook that must fail closed.
 *
 * It needs an ENTRY OF ITS OWN, not a handler of the SDK's dispatcher: that
 * passes a handler's exit 2 on, but a handler that fails or times out, or a
 * config it cannot read, ends in exit 0, and `onFailure` on its entry would
 * block every tool.
 */

import type {CommandIo} from './save';

import {z} from 'zod';

import {SDK_LATEST, sdkRun} from '../sdk-invocation';
import {processIo} from './save';

/** Claude Code reads exit 2 from a PreToolUse hook as "block this tool call". */
export const HOOK_BLOCK_EXIT = 2;

/** The tool the hook guards, and its settings matcher. */
const HOOK_MATCHER = 'ExitWorktree';

/** Seconds. What takes longer is cut off, and `onFailure` then blocks the call. */
const HOOK_TIMEOUT_S = 30;

/** The first line of every block. In single quotes in sh, so it holds no `'`. */
export const BLOCKED_HEADLINE =
  'worktree-salvage hook: ExitWorktree was BLOCKED, and nothing was removed';

/** What to do instead. The same rule for the quotes. */
export const INSTEAD = `Leave the worktree with ExitWorktree (action: keep). Then, from the main checkout, run: ${sdkRun('worktree-retire finish <the worktree>')} (in a repo without justin-sdk: ${SDK_LATEST} worktree-retire finish <the worktree>). It checks the worktree, saves what must be saved, and removes it, or says why it stays.`;

/** `launcher` as Claude Code runs it: keep passes, and every failure exits 2. */
function failClosed(launcher: string, missing: string | null): string {
  const say = (what: string) => `'${BLOCKED_HEADLINE}: ${what}'`;
  return [
    'payload=$(cat)',
    `case "$payload" in *'"tool_input":{"action":"keep"'*) exit 0;; esac`,
    ...(missing == null
      ? []
      : [
          `command -v ${missing} >/dev/null 2>&1 || { echo ${say(`${missing} is not on PATH. ${INSTEAD}`)} >&2; exit ${HOOK_BLOCK_EXIT}; }`,
        ]),
    `printf '%s' "$payload" | ${launcher} || { code=$?; [ "$code" -eq ${HOOK_BLOCK_EXIT} ] || echo ${say(`${launcher} exited`)} "$code." '${INSTEAD}' >&2; exit ${HOOK_BLOCK_EXIT}; }`,
  ].join('; ');
}

/** The project-level command (D1's hook form of the SDK invocation). */
export const PROJECT_SALVAGE_HOOK_COMMAND = failClosed(
  sdkRun('worktree-salvage hook'),
  null,
);

export const USER_LEVEL_SALVAGE_HOOK_COMMAND = failClosed(
  `${SDK_LATEST} worktree-salvage hook`,
  SDK_LATEST,
);

const PayloadSchema = z.object({
  tool_input: z.unknown().optional(),
  tool_name: z.string(),
});

/** Why this call is blocked; null when it passes. Pure. */
export function blockReason(stdin: string): string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdin);
  } catch (error) {
    return `the hook payload on stdin is not JSON (${String(error)})`;
  }
  const payload = PayloadSchema.safeParse(raw);
  if (!payload.success) {
    return `the hook payload does not name a tool: ${payload.error.issues[0]?.message ?? 'unknown'}`;
  }
  if (payload.data.tool_name !== HOOK_MATCHER) return null;
  const {action} = (payload.data.tool_input ?? {}) as {action?: unknown};
  if (action === 'keep') return null;
  return action === 'remove'
    ? 'Claude Code would delete the worktree without looking at what only it holds'
    : `its action is neither "keep" nor "remove": ${JSON.stringify(action)}`;
}

/** Run the hook on one payload. Returns the exit code, and never throws. */
export async function runHookCommand(
  stdin: string,
  io: Pick<CommandIo, 'stderr'> = processIo(),
): Promise<number> {
  const reason = blockReason(stdin);
  if (reason == null) return 0;
  try {
    await io.stderr(`${BLOCKED_HEADLINE}: ${reason}.\n${INSTEAD}\n`);
  } catch {
    // Nobody reads the text any more; the exit code alone still blocks.
  }
  return HOOK_BLOCK_EXIT;
}

/** The settings entries `hook-json` prints, built as objects and serialised. */
export function hookSettingsJson(): string {
  const entry = (command: string) => ({
    hooks: {
      PreToolUse: [
        {
          hooks: [
            {
              command,
              onFailure: 'block',
              timeout: HOOK_TIMEOUT_S,
              type: 'command',
            },
          ],
          matcher: HOOK_MATCHER,
        },
      ],
    },
  });
  return JSON.stringify(
    {
      note: 'justin-sdk never writes settings files. Merge ONE of these by hand; registering it is home-base-us739.4. onFailure needs Claude Code 2.1.295 or later.',
      project: {
        file: '.claude/settings.json',
        settings: entry(PROJECT_SALVAGE_HOOK_COMMAND),
      },
      userLevel: {
        file: '~/.claude/settings.json',
        settings: entry(USER_LEVEL_SALVAGE_HOOK_COMMAND),
      },
    },
    null,
    2,
  );
}

/** `worktree-salvage hook-json`. */
export async function runHookJsonCommand(
  io: CommandIo = processIo(),
): Promise<number> {
  await io.stdout(`${hookSettingsJson()}\n`);
  return 0;
}
