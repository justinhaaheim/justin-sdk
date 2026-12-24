/**
 * `worktree-retire run <plan file>` (home-base-rub4v.1.1). JUSTIN RUNS THIS;
 * Claude never does (project-forensics act.md: removing a worktree is his).
 *
 * It refuses without a terminal, prints the plan, and asks him to type the
 * number of worktrees it will remove. Then each eligible one goes through
 * finish-one.ts, the same function that `finish` and `sweep` use: checked against
 * the plan, saved, recorded, checked again, removed. It accepts no hold. The
 * typed count is its consent, so the `remove` switch does not apply to it; its
 * help and the page say so (F9).
 *
 * It stops as finish does (outcomes.ts), and names the ones it did not come to.
 */

import type {CommandIo} from '../worktree-salvage/save';
import type {Measured} from '../worktree-salvage/status';
import type {FinishSeams} from './finish-one';

import {readFileSync} from 'fs';
import {createInterface} from 'readline/promises';

import {formatLocalTimestamp} from '../date';
import {processIo} from '../worktree-salvage/save';
import {broughtBack, judgePlan} from './backlog';
import {appendLog} from './finish-one';
import {assertUnderInterlock} from './interlock';
import {finishAll, renderOutcomes} from './outcomes';
import {type Plan, PLAN_SCHEMA_VERSION, PlanSchema, renderPlan} from './plan';
import {isArchiving} from './settings';

/** What `run` needs beyond CommandIo: is there a terminal, and how to ask. */
export interface RetireIo extends CommandIo {
  isTty: boolean;
  /** Ask one question; null when the input ended without an answer. */
  prompt: (question: string) => Promise<string | null>;
}

export function processRetireIo(): RetireIo {
  return {
    ...processIo(),
    isTty: process.stdin.isTTY === true && process.stdout.isTTY === true,
    prompt: async (question) => {
      const reader = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        return await reader.question(question);
      } catch {
        return null;
      } finally {
        reader.close();
      }
    },
  };
}

export interface RunCommandArgs {
  planFile: string;
  seams?: FinishSeams;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Read and validate a plan file. */
export function readPlanFile(path: string): Measured<Plan> {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf-8');
  } catch (error) {
    return {error: `cannot read ${path}: ${messageOf(error)}`, ok: false};
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    return {error: `${path} is not JSON: ${messageOf(error)}`, ok: false};
  }
  const version = (json as {schema?: unknown} | null)?.schema;
  if (typeof version === 'number' && version !== PLAN_SCHEMA_VERSION) {
    return {
      error: `${path} is a plan of schema ${version}, made with other checks than today's (schema ${PLAN_SCHEMA_VERSION}); make a new plan with \`worktree-retire plan\``,
      ok: false,
    };
  }
  const parsed = PlanSchema.safeParse(json);
  if (!parsed.success) {
    return {
      error: `${path} is not a worktree-retire plan: ${parsed.error.issues
        .slice(0, 3)
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')}`,
      ok: false,
    };
  }
  return {ok: true, value: parsed.data};
}

/** `worktree-retire run`. 0: every eligible worktree removed. 1: any not removed. 2: refused. */
export async function runRunCommand(
  args: RunCommandArgs,
  io: RetireIo = processRetireIo(),
): Promise<number> {
  const refuse = async (why: string, code = 2) => {
    await io.stderr(`worktree-retire run: refused, nothing removed: ${why}\n`);
    return code;
  };
  if (!io.isTty) {
    return await refuse(
      'it needs a terminal, because you confirm by typing the count',
    );
  }
  const read = readPlanFile(args.planFile);
  if (!read.ok) return await refuse(read.error);
  const plan = read.value;
  // What an earlier run of this plan removed is not asked about again (K3).
  const judged = judgePlan(plan, [], io.env);
  if (!judged.ok) return await refuse(judged.error);
  const {back, problems, removed, unsure} = judged.value;
  const targets = plan.repos.flatMap((repo) =>
    repo.worktrees
      .filter(
        (w) =>
          w.verdict === 'eligible' &&
          !removed.has(w.path) &&
          !back.has(w.path) &&
          !unsure.has(w.path),
      )
      .map((planned) => ({
        defaultBranch: repo.defaultBranch,
        path: planned.path,
        planned,
        repoRoot: repo.repoRoot,
      })),
  );
  for (const target of targets) {
    assertUnderInterlock(target.repoRoot);
    assertUnderInterlock(target.path);
  }
  await io.stdout(
    `${renderPlan(plan, args.planFile, io.stdoutStyle, {archiving: isArchiving(io.env), eligibleOnly: true})}\n\n`,
  );
  for (const problem of problems) {
    await io.stdout(`COULD NOT READ a record: ${problem}\n\n`);
  }
  if (removed.size > 0) {
    await io.stdout(`Already removed: ${removed.size} of these.\n\n`);
  }
  await io.stdout(broughtBack(plan, judged.value));
  if (targets.length === 0) {
    await io.stdout('Nothing to remove.\n');
    return 0;
  }
  const seams = args.seams ?? {};
  const stamp = formatLocalTimestamp(seams.now ?? new Date());
  const count = String(targets.length);
  const answer = await io.prompt(
    `Each one is checked again, saved and recorded first (worktree-retire log shows the records).\nType ${count} to remove these ${count} worktrees, or anything else to stop: `,
  );
  const agreed = answer?.trim() === count;
  try {
    appendLog(io.env, {
      command: 'run',
      outcome: agreed ? 'ok' : 'refused',
      plan: args.planFile,
      run: stamp,
      step: 'confirm',
      typed: answer,
    });
  } catch (error) {
    if (agreed) {
      return await refuse(`the log cannot be written: ${messageOf(error)}`, 1);
    }
  }
  if (!agreed) {
    return await refuse(
      `you typed ${JSON.stringify(answer?.trim() ?? '')}, not ${count}`,
    );
  }
  const all = await finishAll(
    targets,
    {
      command: 'run',
      dryRun: false,
      env: io.env,
      machine: null,
      seams,
      stamp,
      verdicts: [],
    },
    io,
  );
  await io.stdout(`\n${renderOutcomes(all, io.stdoutStyle)}\n`);
  return all.notTried.length === 0 &&
    all.outcomes.every((o) => o.kind === 'removed')
    ? 0
    : 1;
}
