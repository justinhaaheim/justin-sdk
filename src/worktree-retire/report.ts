/**
 * `worktree-retire plan --report`: a plan file, and the verdicts on it, as the
 * page Justin decides on (home-base-qxz04.31.3). It always renders a plan FILE,
 * because `finish --plan` later takes that same file.
 *
 * IT STORES NOTHING but the page (home-base-qxz04.31.6): a verdict on it is a
 * draft that nobody has answered. Only `finish` stores a keep or merge verdict.
 */

import type {CommandIo} from '../worktree-salvage/save';

import {resolve} from 'path';

import {readVerdictsFile, type Verdict} from './accept';
import {judgePlan} from './backlog';
import {unknownNames} from './finish';
import {assertUnderInterlock} from './interlock';
import {planWorktrees} from './plan';
import {readReportFacts} from './report-facts';
import {goingRows, groupPlan, stayingRows} from './report-groups';
import {renderReportPage, writeReportFile} from './report-page';
import {readPlanFile} from './run';
import {archiveRoot} from './settings';

export interface ReportArgs {
  planFile: string;
  reportFile: string;
  verdictsFile: string | null;
}

/** Exit 0 with the page written; 1 when it could not be; 2 on a file that does not read. */
export async function writeReport(
  args: ReportArgs,
  io: CommandIo,
): Promise<number> {
  const refuse = async (why: string, code: number) => {
    await io.stderr(`worktree-retire plan: no page was written: ${why}\n`);
    return code;
  };
  const planFile = resolve(io.cwd, args.planFile);
  const plan = readPlanFile(planFile);
  if (!plan.ok) return await refuse(plan.error, 2);
  let verdicts: Verdict[] = [];
  if (args.verdictsFile != null) {
    const read = readVerdictsFile(resolve(io.cwd, args.verdictsFile));
    if (!read.ok) return await refuse(read.error, 2);
    verdicts = read.value;
  }
  for (const repo of plan.value.repos) {
    if (repo.worktrees.length > 0) assertUnderInterlock(repo.repoRoot);
  }
  // The same reading that finish makes of this plan and these verdicts.
  const judged = judgePlan(plan.value, verdicts, io.env);
  if (!judged.ok) return await refuse(judged.error, 1);
  const {names, problems} = judged.value;
  const unknown = unknownNames(verdicts, names, 'of the plan', problems);
  if (unknown != null) return await refuse(unknown, 2);
  const archive = archiveRoot(io.env);
  if (!archive.ok) return await refuse(archive.error, 1);
  const groups = groupPlan(plan.value, judged.value, archive.value != null);
  const going = goingRows(groups);
  const facts = await readReportFacts(
    going,
    [...going, ...stayingRows(groups)],
    archive.value,
  );
  const reportFile = resolve(io.cwd, args.reportFile);
  const problem = writeReportFile(
    reportFile,
    renderReportPage(groups, facts, {
      archive: archive.value,
      createdAt: plan.value.createdAt,
      idle: planWorktrees(plan.value).some((one) => one.idle != null),
      planFile,
      unreadRecords: problems,
    }),
  );
  if (problem != null) return await refuse(problem, 1);
  const agree = groups.agree.reduce((sum, one) => sum + one.rows.length, 0);
  await io.stderr(
    `Page: ${reportFile}\n${groups.total} worktrees: ${groups.asIs.length} go as they are, ${groups.step.length} after a step, ${groups.remote.length} not merged but on the remote, ${agree} if he agrees, ${stayingRows(groups).length} stay, ${groups.removed.length} already removed.\n`,
  );
  return 0;
}
