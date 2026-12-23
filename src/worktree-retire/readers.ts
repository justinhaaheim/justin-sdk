/**
 * Read many worktrees with a few child processes (home-base-qxz04.31: 544
 * worktrees, at most 5 readers at once, because the Mac is usually busy).
 *
 * Each child runs this file, gets one task at a time over Bun's IPC, and
 * answers with evidence. The environment is inherited, so the interlock holds
 * there too. A child that dies, or answers with something else, never makes a
 * worktree look clean: that one is held, with the reason, and a new child takes
 * the rest.
 */

import {readWorktree, unreadEvidence, type WorktreeTask} from './evidence';
import {EvidenceSchema, type WorktreeEvidence} from './evidence-types';
import {assertUnderInterlock} from './interlock';

export const MAX_READERS = 5;
/** Fewer than this are read here: a child costs more than it saves. */
const WORTH_A_CHILD = 4;

type Settle = (evidence: WorktreeEvidence) => void;

interface Reader {
  close: () => void;
  read: (task: WorktreeTask) => Promise<WorktreeEvidence>;
}

function startReader(argv: readonly string[]): Reader {
  let current: {settle: Settle; task: WorktreeTask} | null = null;
  let ended: string | null = null;
  const settle = (evidence: WorktreeEvidence) => {
    const waiting = current;
    current = null;
    waiting?.settle(evidence);
  };
  const child = Bun.spawn([...argv], {
    ipc: (message) => {
      if (current == null) return;
      const parsed = EvidenceSchema.safeParse(message);
      settle(
        parsed.success && parsed.data.path === current.task.path
          ? parsed.data
          : unreadEvidence(current.task, 'its reader gave no usable answer'),
      );
    },
    onExit: (_process, code, signal) => {
      ended = `its reader ended early (${signal == null ? `exit ${String(code)}` : `signal ${signal}`})`;
      if (current != null) settle(unreadEvidence(current.task, ended));
    },
    serialization: 'json',
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return {
    close: () => {
      child.kill();
    },
    read: (task) =>
      new Promise((resolveRead) => {
        if (ended != null) {
          resolveRead(unreadEvidence(task, ended));
          return;
        }
        current = {settle: resolveRead, task};
        try {
          child.send(task);
        } catch (error) {
          settle(unreadEvidence(task, `its reader is gone: ${String(error)}`));
        }
      }),
  };
}

/** Evidence for every task, in the order given. `argv` is a seam for tests. */
export async function readAll(
  tasks: readonly WorktreeTask[],
  options: {argv?: readonly string[]; readers?: number} = {},
): Promise<WorktreeEvidence[]> {
  const readers = Math.min(options.readers ?? MAX_READERS, tasks.length);
  if (options.readers == null && tasks.length < WORTH_A_CHILD) {
    return tasks.map(readWorktree);
  }
  const argv = options.argv ?? [process.execPath, import.meta.path];
  const results = new Map<number, WorktreeEvidence>();
  let next = 0;
  const work = async () => {
    let reader = startReader(argv);
    for (;;) {
      const index = next;
      next += 1;
      const task = tasks[index];
      if (task == null) break;
      const evidence = await reader.read(task);
      results.set(index, evidence);
      // A reader that failed one is replaced, so it cannot fail them all.
      if (evidence.holds.some((entry) => entry.detail.includes('its reader'))) {
        reader.close();
        reader = startReader(argv);
      }
    }
    reader.close();
  };
  await Promise.all(Array.from({length: readers}, work));
  return tasks.map(
    (task, index) =>
      results.get(index) ?? unreadEvidence(task, 'its reader never answered'),
  );
}

if (import.meta.main) {
  process.on('message', (message: WorktreeTask) => {
    assertUnderInterlock(message.path);
    process.send?.(readWorktree(message));
  });
}
