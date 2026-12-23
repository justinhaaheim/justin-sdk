#!/usr/bin/env bun

/**
 * repo-status — what to know about a repo before starting work in it, and a
 * reconcile ledger of its branches.
 *
 * `status` prints READ FIRST and the sections behind it (sessions, questions,
 * beads, the device; project-state/), then the ledger; `--ledger-only` prints
 * the ledger alone (home-base-5igc3.116). This file is the ledger's command and
 * the flags. It is loaded on every justin-sdk command, so it must not import
 * project-state/ statically: that reaches zod.
 *
 * The ledger inventories worktrees, local and remote branches, PR state and archive
 * mirrors, and gives every branch a DISPOSITION with a one-line why. The point
 * is to split a reconcile into a mechanical part that is correct every time and
 * a judgment part that is small enough to actually look at.
 *
 * The primary audience is Claude Code, not a human reading a terminal. That
 * drives most of the ergonomics here: inspect SUBCOMMANDS so a reader never has
 * to jq a blob, and a `--help` carrying a usage NARRATIVE so no external memory
 * is needed to drive the tool.
 *
 * It USED to drive the output format too — YAML by default, on the reasoning
 * that a consistently-keyed object is what a program should read. That was
 * reversed on 2026-09-07 (home-base-qyu1.33.5). The readable ledger says the same
 * things in about a fifteenth of the bytes, and the premise turned out to be
 * wrong in a specific way: the questions an agent brings to this tool are the
 * same ones a person brings — what is open, how old, did it land, what will
 * merging cost — and a rendering that answers those in prose answers them for
 * both. `--yaml` and `--json` remain for scripts and for the fields the ledger
 * summarises away, over the identical object.
 *
 * Part of home-base-qyu1.
 */

import type {SessionsSection} from './views';
import type {Argv} from 'yargs';

import yargs from 'yargs';
import {hideBin} from 'yargs/helpers';

import {outputStyle, shouldStyle} from '../cli-style';
import {answerHelpValue} from '../help-summary';
import {
  getSdkVersion,
  helpHeader,
  helpWrapWidth,
  UNKNOWN_VERSION,
} from '../sdk-identity';
import {writeStdoutSync} from '../write-stdout';
import {
  type BranchSafety,
  proveBranchSafe,
  readBaselines,
} from './branch-safety';
import {
  DEFAULT_STATUS_SINCE_DAYS,
  detectDefaultBranch,
  resolveCommit,
} from './core';
import {DEFAULT_PAIR_CAP} from './overlap';
import {buildPlan, executePlan, executeRemotePlan, renderPlan} from './plan';
import {renderReportPretty} from './pretty';
import {buildReport, type ReportOptions, type RepoStatusReport} from './report';
import {REPO_STATUS_SUMMARY} from './summary';
import {renderCheckouts, renderSessions} from './views';

const TOP_NARRATIVE = `
TYPICAL USAGE

  Before you start work in a repo:

    repo-status status --about <words from the request>
                                     READ FIRST: what would change how you
                                     start. Then who is working there, what is
                                     waiting on an answer, the beads that match,
                                     and the branch ledger
    repo-status status <repo> --read-first-only
                                     READ FIRST alone, for any repo in ~/Dev

  Reconciling a repo is: get the facts, judge the residual, then act.

    repo-status status --ledger-only the ledger — every branch, by disposition
    repo-status status --ledger-only --checkouts --sessions
                                     the ledger, then every checkout's own
                                     state and every recent Claude session
    repo-status repos                every repo with a Claude session lately
    repo-status branch <name>        one branch, commit by commit, with proof
    repo-status plan-experimental    ALPHA. the proposed cleanup, as a dry run
    repo-status apply-experimental   ALPHA. archive finished branches (mutates)
    repo-status --help=summary       what this is and when to use it, briefly

  'status' and 'branch' are read-only, apart from the fetch described below, and
  are the two you should reach for first. Most branches resolve to 'merged' or 'mirrored' and need no thought.
  Anything marked 'review' or 'needs-judgment' is where your attention actually
  belongs — run 'branch <name>' on those to see the evidence.

  THE CLEANUP COMMANDS ARE ALPHA, and the '-experimental' in their names is not
  decoration. Both act on 'provenSafe', and in 2026-08 a family of bugs was
  found in the evidence layer that computes it — bugs that FABRICATED safe
  verdicts rather than crashing. They are fixed; more are likely. Treat every
  verdict either command gives you as a claim to check, not a result to act on.
  'apply-experimental' additionally refuses to run without an explicit
  --experimental-acknowledge-data-loss-risk.

  'status' fetches origin first, which moves refs/remotes/origin/* and nothing
  else. '--no-fetch' or GIT_OPTIONAL_LOCKS=0 skips that, and the output says so.

  Nothing else here mutates the repo except 'apply-experimental'. It RENAMES finished
  local branches to archive/<name> rather than deleting them, so a wrong
  disposition costs a confusing ref rather than the work. Remote branches are a
  different matter: 'apply-experimental --safe-only --include-remote --yes'
  pushes archive/<name>, confirms it landed, and then DELETES the original off
  the shared remote, which nothing can undo. Nothing else in this tool can
  modify a remote.
`.trim();

/**
 * The ALPHA warning. Printed on stderr before every `plan-experimental` and
 * `apply-experimental` run, and there is deliberately no way to suppress it
 * (home-base-qyu1.29).
 *
 * WHY IT IS THIS LOUD. The bugs that prompted it did not fail loudly — they
 * fabricated `provenSafe`, so the tool's output looked exactly like a correct
 * answer. Nothing in a plan's own appearance distinguishes a good verdict from
 * a bad one, which means the caution cannot come from reading the output; it
 * has to be attached to the act of running the command.
 *
 * WRITTEN FOR AN AGENT as much as for a person. The intended conclusion from
 * reading this mid-session is a specific one — "check this plan myself before I
 * apply anything" — so it states the failure MODE (fabricated proof, not a
 * crash), the blast radius (remote deletion, unrecoverable), and the action, in
 * that order. A generic "this is experimental software" would produce no
 * conclusion at all, which is the failure mode of most such banners.
 *
 * On stderr rather than stdout so it never contaminates `--json`/`--markdown`
 * output; the plan object carries `stability: 'alpha'` for the readers that
 * only ever see stdout.
 */
const ALPHA_BANNER = `
══════════════════════════════════════════════════════════════════════════════
ALPHA — do not act on this command's verdicts without checking them yourself.

In 2026-08 a family of bugs was found in the evidence layer that decides
'provenSafe', which is the only thing plan and apply act on. They did not
crash: they FABRICATED proof, so branches whose work was preserved nowhere were
presented as proven safe. Those particular bugs are fixed. The layer has now
demonstrated how it fails, and more of them are likely still in it.

Blast radius: 'apply-experimental --include-remote' DELETES branches on the
shared remote. That is effectively irreversible — there is no reflog on the far
end and nobody else's clone is a backup. Local archiving is a rename and stays
recoverable; a remote deletion does not.

So: read the plan in full and confirm for yourself that each branch's work
really is preserved BEFORE any apply. Prefer plan-only use. Do not run this
unattended and do not build automation on top of it.
══════════════════════════════════════════════════════════════════════════════
`.trim();

/** The banner, on stderr, before anything else the command prints. */
function warnAlpha(): void {
  console.error(ALPHA_BANNER);
}

const STATUS_NARRATIVE = `
What to know about a repo before you start work in it, then its branch ledger.
In this order, for each repo:

  READ FIRST       what would change how you start, each with the command that
                   shows more: main ahead of or behind origin, open pull
                   requests, every session working there now, every question
                   that blocks, and everything that matches --about. It ends
                   with what was read: when origin was fetched, how many
                   branches, open pull requests and checkouts were compared with
                   --about, and either that nothing else there matches or what
                   could not be compared
  MAIN             the default branch against origin, just fetched
  SESSIONS         each Claude Code session with work or a window open: working,
                   waking, paused, idle or closed, and what its checkouts touch
  BEADS AND QUESTIONS
                   every open question; each open bead that matches --about, and
                   who holds the ones in progress
  REACHING THE DEVICE
                   for an app: builds, paired devices, what would stop a result
                   from reaching one; without eas.json, the Xcode project and
                   the package.json scripts that ship it (never run)
  PULL REQUESTS, WORKTREES, BRANCHES
                   every open one, at any age, with the files it touches
  BRANCH LEDGER    what --ledger-only prints, unchanged

  repo-status status --about src/recipes --about oven-timer
                                     match a request: part of a path, a branch, a
                                     title or a bead's text; repeat the flag
  repo-status status recipe-box garden-planner
                                     other repos: a name under ~/Dev, or a path
  repo-status status recipe-box --read-first-only
                                     READ FIRST and the command for the rest: the
                                     short form, a screen or two
  repo-status status --ledger-only   the ledger alone: no fetch, no sessions, no
                                     beads, no device. Use it to skim many repos
  repo-status status --no-fetch      everything, compared with origin as this
                                     clone last saw it

The output can be thousands of lines in a busy repo, and Claude Code shows an
agent only the start of a long output. READ FIRST is at the start for that
reason. Start with --read-first-only when you do not need the rest.

THE FETCH is the one write: 'git fetch origin' with no tags, no pruning and no
submodules, under a 60 s limit. It moves refs/remotes/origin/* and FETCH_HEAD.
It is skipped, and the output says so, with --no-fetch or when you set
GIT_OPTIONAL_LOCKS=0. It is refused when origin has another refspec than the
default one.

COULD NOT CHECK is never "none". A section that could not be read says so, with
the reason and the command that failed. Two sources are home-base's own programs
(the sessions inbox and which sessions are working); without a home-base
checkout they say that. Run it with the Claude Code sandbox off: the fetch, gh,
the process list and the device need it.

--json AND --yaml print the ledger's object as before, with everything above
under one new key, 'facts' ('.facts.readFirst', '.facts.readFirstCoverage',
'.facts.sections'). Two or more repos give an array.

--from-prompt reads a message on stdin and prints READ FIRST of the ~/Dev repos
it names: at most 3 repos, 19 s and 10,000 characters, and it says what it left
out. The SDK's prompt-context hook runs it on each message to a mayor session
once ~/.config/project-state/config.json holds {"everyMayorMessage": true}. With
no such file it prints nothing.

THE LEDGER is the branches that are still live, how far each diverges
from the baseline, whether it still merges, and a disposition with a one-line
reason.

WHAT IS IN THE LEDGER BY DEFAULT, and what is not. Two filters run before
anything is measured, because they are also what makes this command fast:

  --since-days 90    branches with no commit in that window are dropped
  archive/* hidden   they are finished work a previous reconcile dealt with

A branch with a WORKTREE is exempt from both, however old and however named.
Whatever the filters drop is COUNTED, in the 'filtered' block that is present on
every report — a shorter ledger always says it is shorter, so it can never be
read as a smaller repo. '--all' turns both off; '--since-days <n>' and
'--include-archive' turn off one each. 'plan-experimental' and
'apply-experimental' are never filtered, because a partial cleanup plan is worse
than none.

  merged          every unique commit is on the baseline by content — nothing to lose
  mirrored        not on the baseline, but preserved in an exact, current archive/* mirror
  review          evidence conflicts or is incomplete — look before acting
  needs-judgment  real unmerged work with no proof it is preserved anywhere

Ahead/behind counts are reported alongside the disposition, not replaced by it.
Every row also states what those counts already prove about MERGING, so nothing
has to re-derive it with 'git merge-base --is-ancestor':

  fast-forward        the baseline is an ancestor of the branch (behind 0) —
                      merging it in fast-forwards, no merge commit
  merge-needed        both sides moved — merging writes a merge commit
  already-up-to-date  the branch holds nothing the baseline lacks
  unknown             the ahead/behind counts could not be computed at all, so
                      nothing here is known — such a row reports ahead and
                      behind as null and is always 'review', never proven safe

That is a sha-reachability fact and is deliberately independent of the
content-based disposition: a squash-merged branch is 'merged' AND 'merge-needed'
at the same time, and both readings are worth having.

When git cannot LIST something, this says so rather than reporting nothing.
'branches' and 'summary' become null (never an empty ledger), 'worktrees' becomes
null, an 'enumerationFailures' entry names the exact command that failed, and the
exit code is non-zero. Worth knowing: one unreadable object behind ANY ref tip
loses the branch listing for the whole repo, so "no branches" and "could not read
the branches" are states worth telling apart.

The same holds when git cannot READ a file the proof needs. A changed path that
comes back unreadable on the baseline is recorded as 'unreadable' — never as a
path the baseline no longer has, which for a DELETED file would read as "the
deletion already landed" — and the branch goes to 'review' naming the command
that failed. One missing tree object is enough to produce this while every other
command still answers, so 'git fsck' is the follow-up.

A 'submodules' section reports each submodule's recorded gitlink separately,
because the questions there are different ones:

  severe          the recorded pointer is on no remote (every fresh clone, CI run
                  and 'git worktree add' fails on it), the checkout holds commits
                  that exist on no remote, or a BRANCH records a pointer that is
                  on no remote — merging it would publish an unresolvable gitlink
  advisory        the checkout is behind its remote (stale base, and therefore
                  probably stale dependencies), the pointer is missing from THIS
                  checkout's object store, or the parent's worktrees disagree
  ok              nothing to do

It also reads the gitlink every BRANCH records and compares it to the baseline's,
because that is what decides whether a merge is mechanical: two branches
recording different submodule commits conflict on the gitlink, and git resolves
that with neither side's content — somebody has to choose a submodule commit.
Only branches that DISAGREE are printed, so a repo where they all agree says
nothing; 'branchPointers' still reports that it looked and how many it compared,
so the silence is a claim rather than an absence.

Every submodule finding names the QUESTION its numbers answer, because the same
number means opposite things: "behind by 49" is noise for "can I delete this"
and load-bearing for "am I building on current code".

WILL IT ACTUALLY MERGE. 'mergeShape' says whether merging fast-forwards — a
sha-reachability fact, free. 'mergePreview' says whether it APPLIES, by running
a real three-way merge in the object store ('git merge-tree --write-tree'; no
worktree, no index, nothing to clean up), and names the conflicting files when
it does not. Three states, and the third one matters: 'clean', 'conflicts', and
'unmeasured' for the merges git could not compute at all. Note that merge-tree
exits non-zero for a CONFLICT and for a FAILURE alike, so 'unmeasured' is never
inferred from the exit code — it means no merged tree came back.

WHICH BRANCHES ARE IN EACH OTHER'S WAY. The 'overlaps' section reads each
branch's changed-file set (one 'git diff' per branch, linear), intersects them
in memory, and then merge-checks only the pairs that actually share a file, up
to '--pair-cap'. It always reports how many pairs it considered, how many shared
files, how many it merge-checked and how many the cap dropped, so "no overlaps"
is never confusable with "did not look".

  repo-status status                 the ledger, filtered, with merge previews
  repo-status status --all           every branch, however old, archive/* too
  repo-status status --no-content    skip per-commit proofs — fast, but dispositions
                                     stay conservative because nothing is proven
  repo-status status --no-prs        skip the network entirely
  repo-status status --no-submodules skip the submodule section
  repo-status status --submodule-stores
                                     also open EVERY worktree's submodule object
                                     store, not just this worktree's — each linked
                                     worktree has its own store, and 'git worktree
                                     remove' deletes it along with anything unpushed
  repo-status status --yaml          the full typed objects as YAML
  repo-status status --json          the same object as JSON
  repo-status status --no-merge-preview --no-overlaps
                                     skip the merge questions entirely

CHECKOUTS AND SESSIONS (opt-in; home-base-39co9.5). Two sections that print
AFTER the ledger, and only when asked for, with --ledger-only or without:

  repo-status status --checkouts     every checkout of the repo, primary first:
                                     its merge state (the ledger row's verdict,
                                     by content — never a commit count),
                                     evidence, pull request, upstream and
                                     unpushed commits, last commit, uncommitted
                                     paths, and open beads only its branch has
  repo-status status --sessions      every Claude Code session LAUNCHED in the
                                     repo or its worktrees in the last
                                     --sessions-days (14): its thread, your
                                     first and last message, Claude's last
                                     response, and the command that resumes it
  repo-status status --sessions --message-chars 0
                                     the same, messages uncut (default 400)

Sessions are read from the transcripts under ~/.claude/projects, and LAST
ACTIVITY is each transcript's last user or assistant record, never the file's
mtime, and never a record Claude Code writes into an idle session (a reloaded
mod's notice, an away summary). A session started elsewhere that cd'd in is
listed by 'repo-status repos', not here.
'--json' and '--yaml' carry both sections whole, messages uncapped.

FORMAT. Readable text is the DEFAULT, for agents as much as for
people: it carries the same answers in roughly a fifteenth of the bytes, and the
questions an agent asks of this tool turn out to be the questions a person asks.
'--yaml' and '--json' render the full typed object, which is what a script wants
and what to reach for when you need a field the text summarises away.

ANSI styling appears only on an interactive terminal (and never when NO_COLOR is
set), so piped and tool-call output stays plain text.
`.trim();

const REPOS_NARRATIVE = `
Every repo with a Claude Code session in the window, most recently active
first: how many sessions, when it was last active, how many of them recorded a
thread report, and its primary checkout's branch, checkout count, uncommitted
paths, upstream and last commit.

READ ONLY. It reads the transcripts under ~/.claude/projects, the thread beads
and git; nothing is fetched or written. A repo is its main checkout: sessions in
its worktrees and subdirectories count toward it. LAST ACTIVITY is each
transcript's last user or assistant record, never the file's mtime (cmux's
resume touches old transcripts) and never a record Claude Code writes into an
idle session (a reloaded mod's notice, an away summary).

  repo-status repos                  the last 14 days, repos under ~/Dev
  repo-status repos --days 3         a shorter window
  repo-status repos --root /         every directory, temp-dir test probes too
  repo-status repos --json           the summaries as JSON

Next, for one repo: repo-status status --repo <path> --checkouts --sessions
`.trim();

/** The default window of `--sessions` and `repos`, in days. */
const DEFAULT_SESSION_DAYS = 14;
/** Where `--sessions` cuts each message preview; 0 prints them whole. */
const DEFAULT_MESSAGE_CHARS = 400;

const BRANCH_NARRATIVE = `
The comprehensive deep-dive on ONE branch. Use it on anything 'status' marked
'review' or 'needs-judgment'.

Shows every commit the branch has that the baseline does not, whether each is
present on the baseline by patch-id (which sees through squash-merge, rebase and
cherry-pick), and for anything patch-id could not match, a per-changed-file
comparison against the baseline. This is the proof behind a 'merged' verdict.

It also carries the full 'changedFiles' list and the merge preview, which the
ledger deliberately summarises rather than prints. Nothing is filtered here —
naming a branch is asking about that branch.

  repo-status branch my-feature
  repo-status branch my-feature --json
`.trim();

const PLAN_NARRATIVE = `
ALPHA — READ THIS FIRST

  This command is unstable and its verdicts have been wrong in the worst
  possible way. In 2026-08 a family of bugs was found in the evidence layer
  that decides 'provenSafe': they did not crash, they FABRICATED proof, so
  branches whose work existed nowhere else were presented as proven safe. Those
  bugs are fixed. The layer has demonstrated how it fails and more are likely.

  So a plan from this command is a set of CLAIMS TO CHECK, not a result to act
  on. Read every entry, and use 'branch <name>' to see the evidence behind any
  row you are about to let 'apply-experimental' touch — especially anything in
  the remote group, where applying deletes a branch off the shared remote and
  nothing can undo that. Do not count on this in production and do not build
  automation on it. Plan-only use is the use this tool is currently good for.

  The plan object carries 'stability: alpha' in every format, so a consumer
  reading it later still knows what it came from.

WHAT IT DOES

The proposed cleanup as a DRY RUN, grouped by safety. Nothing is executed.

Read it, then run 'apply-experimental --safe-only' to execute the proven-safe
group. Entries whose 'target' is 'archive/<name>' are renames, which preserve
every commit. Branches needing judgment are listed for your attention but are
never actioned automatically, by design.

Remote branches get their own group, carrying the EXACT push and delete commands
that would run, in order — in every output format. They are executed only by
'apply-experimental --safe-only --include-remote --yes' — never by a bare
--safe-only run.

There is NO plan at all when the branch listing could not be read: an empty plan
would read as "nothing to clean up", so this prints why and exits non-zero
instead. And when the WORKTREE listing could not be read, every local branch goes
to the manual group — whether one is checked out is then unknown, and git does
not refuse to rename a checked-out branch.

  repo-status plan-experimental              YAML: the plan object, same schema
                                             as 'status'
  repo-status plan-experimental --json       the identical object as JSON
  repo-status plan-experimental --markdown   prose dry run, grouped under
                                             headings, for a human to read and
                                             approve

YAML is the default because the plan is a structured object and the primary
reader is a program. --markdown is the same content written for a person; it is
also what 'apply-experimental' prints as its confirmation preview when you leave
off --yes.
`.trim();

const APPLY_NARRATIVE = `
ALPHA — READ THIS FIRST

  This is the only command in the tool that destroys anything, and it is the
  least trustworthy one in it. It acts on 'provenSafe', and in 2026-08 a family
  of bugs was found in the evidence layer that computes it: they did not crash,
  they FABRICATED proof, so branches whose work was preserved nowhere were
  handed to this command as proven safe. Those bugs are fixed. The layer has
  demonstrated how it fails and more of them are likely still there.

  Locally that is survivable — this archives by RENAMING, so a wrong verdict
  costs you a confusingly-named ref rather than the work. With --include-remote
  it is not: the original branch is DELETED off the shared remote, there is no
  reflog on the far end, and nobody else's clone is a backup.

  Because of that, executing anything requires
  --experimental-acknowledge-data-loss-risk on top of --safe-only and --yes.
  Typing it is the acknowledgement; there is no config, env var or short form.
  Do not count on this command in production, do not run it unattended, and do
  not build automation on it.

  What to do instead: run 'plan-experimental', read it in full, and use
  'branch <name>' to check the evidence behind every row you are about to let
  this touch. If you have not done that, you are not ready to run this.

WHAT IT DOES

Executes the cleanup. Requires --safe-only (the only supported mode today), an
explicit --yes, and --experimental-acknowledge-data-loss-risk.

It RENAMES finished branches to archive/<name> rather than deleting them, so
every commit stays reachable even if the disposition engine is wrong. The one
exception is a branch an archive/* mirror already holds in full: renaming would
collide with that mirror, and the commits are already preserved, so the
redundant local copy is deleted instead (re-proven against live state first).

Acts ONLY on branches the tool proved safe. It will refuse 'review' and
'needs-judgment' rows even if you ask for them.

  local branches only:

    repo-status apply-experimental --safe-only --yes \\
        --experimental-acknowledge-data-loss-risk

  also archive on the remote — this DELETES branches there:

    repo-status apply-experimental --safe-only --include-remote --yes \\
        --experimental-acknowledge-data-loss-risk

The acknowledgement flag gates EXECUTION, not inspection: leaving off --yes
still prints the confirmation preview and changes nothing, and that dry run
never asks you to acknowledge anything. Looking is free; only acting is gated.

--include-remote is the ONLY way anything reaches the network. Without it this
command cannot modify a remote at all, whatever else you pass. With it, each
remote branch is archived as a push FOLLOWED BY a delete: the archive ref is
pushed at the exact sha that was proven, confirmed present on the remote, and
only then is the original removed. A push or verification that fails leaves the
original branch untouched and moves on. Run 'plan-experimental' first — it
prints the exact push/delete commands.
`.trim();

/**
 * What the OLD names print. They are registered as hidden commands purely so
 * this can run: yargs would otherwise reject `plan` as an unknown command and
 * say nothing about why it went away (home-base-qyu1.29).
 *
 * NOT ALIASED, deliberately. A silent redirect would let a stale skill, script
 * or habit keep driving this tool with no idea that the command it is calling
 * has a known history of fabricating safe verdicts — and the rename exists
 * precisely to interrupt that. The cost of the hard failure is one round trip;
 * the cost of the silent one is that the warning never lands.
 *
 * The last paragraph is the load-bearing one: whatever told the caller to type
 * `plan` predates the rename, so its other claims about this tool are stale too.
 */
const LEGACY_PLAN_MESSAGE = `
'plan' is now 'plan-experimental'. This is a rename, not an alias: nothing
reaches this command any more without passing the ALPHA warning.

  repo-status plan-experimental [--json|--markdown]

If the name 'plan' came from a skill, a script, a README or your own memory,
that source predates the rename — so whatever else it told you about this tool
is worth re-reading before you act on it.
`.trim();

const LEGACY_APPLY_MESSAGE = `
'apply' is now 'apply-experimental'. This is a rename, not an alias: nothing
reaches this command any more without passing the ALPHA warning. It also now
refuses to execute without --experimental-acknowledge-data-loss-risk, in
addition to --safe-only and --yes.

  repo-status apply-experimental --safe-only --yes \\
      --experimental-acknowledge-data-loss-risk

If the name 'apply' came from a skill, a script, a README or your own memory,
that source predates the rename — so whatever else it told you about this tool
is worth re-reading before you act on it. Anything that instructed you to run
this unattended is exactly the advice the rename exists to stop.
`.trim();

/** What a caller must type before `apply-experimental` will execute anything. */
const RISK_ACK_FLAG = 'experimental-acknowledge-data-loss-risk';

const RISK_ACK_REFUSAL = `
refusing to execute without --${RISK_ACK_FLAG}

This command acts on verdicts from a layer that was found fabricating them as
recently as 2026-08 (see above), and with --include-remote it deletes branches
off the shared remote, which cannot be undone. The flag is the acknowledgement
that you have read the plan yourself and are choosing to act on it anyway.

Nothing has been changed. If you have not read the plan in full yet, run
'repo-status plan-experimental --markdown' and do that first.
`.trim();

function render(obj: unknown, json: boolean): string {
  if (json) return JSON.stringify(obj, null, 2);
  // YAML is the default: structured and consistently keyed, but uncluttered
  // enough to read like ordinary stdout — and cheaper in tokens than JSON.
  return Bun.YAML.stringify(obj, null, 2).trimEnd();
}

/**
 * Which rendering a set of flags selects.
 *
 * `ledger` — the readable one — is the DEFAULT for everybody, human and agent
 * alike (2026-09-07). It carries the same answers in roughly a fifteenth of the
 * bytes, and the structured formats stay for scripts and for anything that
 * needs a field the summary drops.
 */
type Format = 'json' | 'ledger' | 'yaml';

/**
 * `--sessions`' section, in both of the forms `emit` may need: the typed one
 * the ledger renders, and the JSON-safe one the structured formats carry.
 * Null when `--sessions` was not asked for.
 */
interface SessionsOutput {
  json: object;
  section: SessionsSection;
}

/**
 * The ledger, then the opt-in sections after it (39co9.5). Appended, never
 * interleaved: the ledger's own bytes are exactly `renderReportPretty`'s, so
 * the default output cannot change because a section exists.
 */
function renderLedger(
  report: RepoStatusReport,
  sessions: SessionsOutput | null,
): string {
  const style = outputStyle();
  return [
    renderReportPretty(report, {color: shouldStyle()}),
    renderCheckouts(report, style),
    sessions == null ? '' : renderSessions(sessions.section, new Date(), style),
  ]
    .filter((block) => block !== '')
    .join('\n\n');
}

/** What the structured formats say on stderr, one line each. */
function structuredNotes(report: RepoStatusReport): string[] {
  const notes: string[] = [];
  if (
    !report.enrichments.prs &&
    report.enrichments.prsUnavailableReason != null
  ) {
    notes.push(
      `note: PR state unavailable — ${report.enrichments.prsUnavailableReason}`,
    );
  }
  // A severe submodule row is the whole reason that section exists: it is the
  // failure that looks fine locally and breaks every clone. On the structured
  // formats it goes to stderr so it cannot be scrolled past; the ledger prints
  // it in the body already, and duplicating it there was measured noise.
  for (const sub of report.submodules.entries) {
    if (sub.severity === 'severe') {
      notes.push(`severe: submodule ${sub.path} — ${sub.why}`);
    }
  }
  // Same reasoning, for the walk that produces the ledger itself: a ledger
  // missing a whole half of its input must not be read as a short one
  // (home-base-qyu1.23). The nulls in the object are the machine-readable form;
  // this is the form that cannot be scrolled past.
  for (const failure of report.enumerationFailures ?? []) {
    notes.push(
      `severe: could not enumerate ${failure.what} — \`${failure.command}\` failed. ${failure.why}. ${failure.diagnose}`,
    );
  }
  return notes;
}

function exitCodeOf(report: RepoStatusReport): number {
  // A failed BRANCH listing leaves nothing of the ledger, so the command did not
  // do what it was asked; a failed worktree listing degrades a report that is
  // still substantially there. Those deserve different exit codes.
  return report.branches == null ? 1 : 0;
}

const NO_REPORT = 'not a git repository (or no baseline branch could be found)';

function emit(
  report: RepoStatusReport | null,
  format: Format,
  sessions: SessionsOutput | null = null,
): number {
  if (report == null) {
    console.error(NO_REPORT);
    return 1;
  }
  const ledger = format === 'ledger';
  writeStdoutSync(
    `${
      ledger
        ? renderLedger(report, sessions)
        : render(
            sessions == null ? report : {...report, sessions: sessions.json},
            format === 'json',
          )
    }\n`,
  );
  // The ledger already carries every note under "what was and was not
  // checked". Repeating them on stderr prints them twice into one terminal.
  if (!ledger) for (const note of structuredNotes(report)) console.error(note);
  return exitCodeOf(report);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------
//
// Each subcommand is a yargs COMMAND MODULE, and the whole set is exposed two
// ways from one definition:
//
//   * `repoStatusCommand` — mounts the group under a host CLI, so
//     `justin-sdk repo-status …` works.
//   * `runCli` — the standalone `repo-status` bin.
//
// The subcommand form is the one that actually travels. A PATH symlink is
// per-machine and never reaches a Claude Code web/cloud session; `bunx
// github:justinhaaheim/justin-sdk repo-status` works anywhere the SDK resolves.
//
// Handlers set `process.exitCode` rather than calling `process.exit`, so
// hosting these inside a larger CLI can never terminate it mid-parse.

/**
 * What each handler reads off `argv`, DERIVED from the builder beside it.
 *
 * yargs types a command object's handler argument as `any`, and that `any` is
 * not a formality: every `args.foo` in a handler was an unchecked read, so a
 * flag renamed in the builder arrived as `undefined` at runtime with nothing
 * failing to compile. Deriving the type from `typeof <name>Builder` rather
 * than restating the flags by hand is what keeps that true after the next edit
 * — a restated shape is just a second thing to forget to update.
 *
 * `GlobalArgs` is intersected in because `--repo` and `--json` are declared on
 * the ROOT parser (buildRepoStatus), not on any subcommand builder, so they
 * reach the handler through yargs' index signature as `any` otherwise.
 */
interface GlobalArgs {
  json: boolean;
  /** Null when it was not typed: read it with `repoOf`. */
  repo?: string;
}

/** The repo `--repo` names, or the current directory when it was not typed. */
function repoOf(args: {repo?: string}): string {
  return args.repo ?? process.cwd();
}

type ArgsOf<B extends (y: never) => {argv: unknown}> = Awaited<
  ReturnType<B>['argv']
>;

const statusBuilder = (y: Argv<GlobalArgs>) =>
  y
    .epilogue(STATUS_NARRATIVE)
    .option('about', {
      describe:
        'What the request is about: part of a path, a branch, a title or a bead’s text. Repeat it for more',
      type: 'string' as const,
    })
    .option('read-first-only', {
      default: false,
      describe: 'Only READ FIRST of each repo, and the command for the rest',
      type: 'boolean' as const,
    })
    .option('ledger-only', {
      default: false,
      describe:
        'Only the branch ledger: no fetch, sessions, questions, beads or device',
      type: 'boolean' as const,
    })
    .option('fetch', {
      default: true,
      describe:
        'Fetch origin first (--no-fetch skips it; so does GIT_OPTIONAL_LOCKS=0)',
      type: 'boolean' as const,
    })
    .option('beads-at', {
      describe: "<repo>=<rev>: read that repo's beads export at a commit",
      type: 'string' as const,
    })
    .option('from-prompt', {
      default: false,
      describe:
        'Read a message on stdin and print READ FIRST of the ~/Dev repos it names',
      type: 'boolean' as const,
    })
    .option('content', {
      default: true,
      describe: 'Run per-commit content proofs (local, thorough)',
      type: 'boolean' as const,
    })
    .option('prs', {
      default: true,
      describe: 'Query GitHub for PR state (network)',
      type: 'boolean' as const,
    })
    .option('submodules', {
      default: true,
      describe: 'Report submodule gitlink state (local, cheap)',
      type: 'boolean' as const,
    })
    .option('submodule-stores', {
      default: false,
      describe:
        "Open every worktree's submodule object store, not just this worktree's",
      type: 'boolean' as const,
    })
    // NO yargs `default` on these three, deliberately. A yargs default lands in
    // `argv` exactly like a typed flag, so `.conflicts('all', 'since-days')`
    // below fires on every run that passes the other one — measured, twice:
    // `all` carried `default: false` until home-base-6i5jz, and every
    // `--since-days` run printed the help screen instead of the ledger. The
    // defaults are applied in the handler instead (an absent `all` reads as
    // off there), and stated in the describe text so `--help` still carries
    // them.
    .option('since-days', {
      describe: `Ignore branches with no commits in this many days (default: ${DEFAULT_STATUS_SINCE_DAYS})`,
      type: 'number' as const,
    })
    .option('include-archive', {
      describe: 'Also list archive/* mirrors (default: hidden)',
      type: 'boolean' as const,
    })
    .option('all', {
      describe:
        'No filtering at all: every branch, however old, archive/* included (default: off)',
      type: 'boolean' as const,
    })
    .option('merge-preview', {
      default: true,
      describe:
        'Run `git merge-tree` per unmerged branch to see if it merges cleanly',
      type: 'boolean' as const,
    })
    .option('overlaps', {
      default: true,
      describe:
        "Read each branch's changed files and cross-compare them for collisions",
      type: 'boolean' as const,
    })
    .option('pair-cap', {
      default: DEFAULT_PAIR_CAP,
      describe: 'Max branch pairs to merge-check, after the shared-file screen',
      type: 'number' as const,
    })
    .option('checkouts', {
      default: false,
      describe:
        "After the ledger: every checkout's merge state, PR, upstream, last commit, uncommitted paths and branch-only beads",
      type: 'boolean' as const,
    })
    .option('sessions', {
      default: false,
      describe:
        "After the ledger: every Claude Code session in the repo in the window, with its thread, your first and last message, Claude's last response and its resume command",
      type: 'boolean' as const,
    })
    .option('sessions-days', {
      default: DEFAULT_SESSION_DAYS,
      describe:
        "--sessions' window, by each transcript's last user or assistant record",
      type: 'number' as const,
    })
    .option('message-chars', {
      default: DEFAULT_MESSAGE_CHARS,
      describe:
        '--sessions cuts each message preview at this many characters; 0 prints them whole',
      type: 'number' as const,
    })
    // No yargs `default` here, for the same measured reason as `since-days`
    // above: a default lands in `argv` exactly like a typed flag, so a
    // `.conflicts('json', 'yaml')` would refuse every run. The two are
    // checked against each other in the handler instead.
    .option('yaml', {
      describe:
        'Emit the full typed object as YAML instead of the ledger (default: ledger)',
      type: 'boolean' as const,
    })
    // Retained so anything that learned `--pretty` when it was opt-in keeps
    // working. It now selects what it would have got anyway.
    .option('pretty', {
      default: false,
      describe: 'Deprecated no-op — the readable ledger is now the default',
      hidden: true,
      type: 'boolean' as const,
    })
    // An explicit --all next to an explicit --since-days is a contradiction —
    // two different windows — and is refused rather than silently resolved,
    // the same reflex as plan-experimental refusing --json with --markdown.
    // --include-archive is NOT in that class: alongside --all it is merely
    // redundant, and --all winning errs toward showing MORE, which is the
    // safe direction for a filter.
    .conflicts('all', 'since-days');

type StatusArgs = ArgsOf<typeof statusBuilder>;

/**
 * What `status` reads off its flags. A plain interface rather than the yargs
 * argv, so the retired `forensics repo` alias can run exactly this command
 * (39co9.5 R3) without going through a parser.
 */
export interface StatusRunArgs {
  /** One value, or an array when the flag was repeated. */
  about?: string[] | string;
  all?: boolean;
  beadsAt?: string[] | string;
  checkouts: boolean;
  content: boolean;
  fetch?: boolean;
  fromPrompt?: boolean;
  includeArchive?: boolean;
  json?: boolean;
  /** Only the branch ledger, as `status` printed before home-base-5igc3.116. */
  ledgerOnly: boolean;
  mergePreview: boolean;
  messageChars: number;
  overlaps: boolean;
  pairCap: number;
  prs: boolean;
  readFirstOnly?: boolean;
  /** `--repo`, only when it was typed: beside `repos` it is refused. */
  repo?: string;
  /** Repos named after `status`: names under ~/Dev, or paths. */
  repos?: readonly string[];
  sessions: boolean;
  sessionsDays: number;
  sinceDays?: number;
  submoduleStores: boolean;
  submodules: boolean;
  yaml?: boolean;
}

const listOf = (value: string[] | string | undefined): string[] =>
  value == null ? [] : [value].flat().map(String);

/** Flags that contradict each other, or need a value. Null when there are none. */
function statusUsageProblem(args: StatusRunArgs): string | null {
  const structured = args.json === true || args.yaml === true;
  const named = args.repos ?? [];
  if (args.json === true && args.yaml === true) {
    return '--json and --yaml select different renderings; pass at most one';
  }
  if (listOf(args.about).some((a) => a.trim() === '')) {
    return '--about needs a value';
  }
  if (named.length > 0 && args.repo != null) {
    return 'name the repos after `status`, or pass --repo; not both';
  }
  if (args.readFirstOnly === true && structured) {
    return '--read-first-only prints text; in --json and --yaml it is .facts.readFirst';
  }
  const factFlags = [
    listOf(args.about).length > 0 ? '--about' : '',
    listOf(args.beadsAt).length > 0 ? '--beads-at' : '',
    args.readFirstOnly === true ? '--read-first-only' : '',
    args.fromPrompt === true ? '--from-prompt' : '',
  ].filter((flag) => flag !== '');
  if (args.ledgerOnly && factFlags.length > 0) {
    return `--ledger-only prints only the branch ledger, so ${factFlags.join(' and ')} would do nothing; pass one or the other`;
  }
  if (
    args.fromPrompt === true &&
    (named.length > 0 || args.repo != null || factFlags.length > 1)
  ) {
    return '--from-prompt takes the repos from the message on stdin; pass it alone';
  }
  return null;
}

function reportOptions(args: StatusRunArgs, cwd: string): ReportOptions {
  return {
    checkouts: args.checkouts,
    content: args.content,
    cwd,
    excludeArchive: !(args.all === true || args.includeArchive === true),
    mergePreview: args.mergePreview,
    overlaps: args.overlaps,
    pairCap: args.pairCap,
    prs: args.prs,
    sinceDays:
      args.all === true ? null : (args.sinceDays ?? DEFAULT_STATUS_SINCE_DAYS),
    submoduleStores: args.submoduleStores,
    submodules: args.submodules,
  };
}

/** `--sessions`' section; null when it was not asked for. */
async function readSessions(
  args: StatusRunArgs,
  report: RepoStatusReport | null,
): Promise<SessionsOutput | null> {
  if (!args.sessions || report == null) return null;
  // LAZY, on purpose: views-run reaches zod, and this module is imported
  // eagerly by cli.ts (see views-run.ts).
  const run = await import('./views-run');
  const section = await run.scanSessionsSection({
    chars: args.messageChars,
    days: args.sessionsDays,
    now: new Date(),
    repoRoot: report.repo.root,
  });
  return {json: run.sessionsJson(section), section};
}

/** `--ledger-only`: each repo's ledger, and nothing else read. */
async function runLedgers(
  args: StatusRunArgs,
  repos: readonly {input: string; path: string}[],
  format: Format,
): Promise<number> {
  const [first] = repos;
  if (repos.length === 1 && first != null) {
    const report = buildReport(reportOptions(args, first.path));
    return emit(report, format, await readSessions(args, report));
  }
  let exitCode = 0;
  const objects: (object | null)[] = [];
  for (const [i, {input, path}] of repos.entries()) {
    const report = buildReport(reportOptions(args, path));
    const sessions = await readSessions(args, report);
    if (format === 'ledger') {
      writeStdoutSync(`${i === 0 ? '' : '\n'}━━ ${input} ━━\n\n`);
      exitCode = Math.max(exitCode, emit(report, format, sessions));
      continue;
    }
    if (report == null) {
      console.error(`${input}: ${NO_REPORT}`);
      objects.push(null);
      exitCode = 1;
      continue;
    }
    objects.push(
      sessions == null ? report : {...report, sessions: sessions.json},
    );
    for (const note of structuredNotes(report)) console.error(note);
    exitCode = Math.max(exitCode, exitCodeOf(report));
  }
  if (format !== 'ledger') {
    writeStdoutSync(`${render(objects, format === 'json')}\n`);
  }
  return exitCode;
}

/** `repo-status status`, start to finish. Returns the exit code. */
export async function runStatus(args: StatusRunArgs): Promise<number> {
  // Read once, here, before anything in this process sets GIT_OPTIONAL_LOCKS:
  // the caller's own value decides whether origin is fetched (M3b).
  const callerEnv = {...process.env};
  const problem = statusUsageProblem(args);
  if (problem != null) {
    console.error(problem);
    return 2;
  }
  if (args.fromPrompt === true) {
    const {runFromPrompt} = await import('./project-state/full-status');
    return await runFromPrompt(callerEnv);
  }
  const named = args.repos ?? [];
  const repos: {input: string; path: string}[] = [];
  if (named.length === 0) {
    const here = repoOf(args);
    repos.push({input: here, path: here});
  } else {
    const {resolveRepo} = await import('./project-state/args');
    for (const input of named) {
      const path = resolveRepo(input);
      if (!path.ok) {
        console.error(path.message);
        return 2;
      }
      repos.push({input, path: path.value});
    }
  }
  const format: Format =
    args.json === true ? 'json' : args.yaml === true ? 'yaml' : 'ledger';
  if (args.ledgerOnly) return await runLedgers(args, repos, format);

  const {runFullStatus} = await import('./project-state/full-status');
  const version = getSdkVersion();
  return await runFullStatus({
    about: listOf(args.about),
    beadsAt: listOf(args.beadsAt),
    callerEnv,
    fetch: args.fetch !== false,
    format,
    ledger: {
      notes: structuredNotes,
      object: async (report) => {
        const sessions = await readSessions(args, report);
        return sessions == null ? report : {...report, sessions: sessions.json};
      },
      options: (path) => reportOptions(args, path),
      structured: (value) => render(value, format === 'json'),
      text: async (report) =>
        renderLedger(report, await readSessions(args, report)),
    },
    readFirstOnly: args.readFirstOnly === true,
    repos,
    style: outputStyle(),
    version: version == null ? UNKNOWN_VERSION : `v${version}`,
  });
}

const statusHandler = async (
  args: StatusArgs & {repos?: string[]},
): Promise<void> => {
  process.exitCode = await runStatus({
    about: args.about,
    all: args.all,
    beadsAt: args.beadsAt,
    checkouts: args.checkouts,
    content: args.content,
    fetch: args.fetch,
    fromPrompt: args.fromPrompt,
    includeArchive: args.includeArchive,
    json: args.json,
    ledgerOnly: args.ledgerOnly,
    mergePreview: args.mergePreview,
    messageChars: args.messageChars,
    overlaps: args.overlaps,
    pairCap: args.pairCap,
    prs: args.prs,
    readFirstOnly: args.readFirstOnly,
    repo: args.repo,
    repos: args.repos,
    sessions: args.sessions,
    sessionsDays: args.sessionsDays,
    sinceDays: args.sinceDays,
    submoduleStores: args.submoduleStores,
    submodules: args.submodules,
    yaml: args.yaml,
  });
};

const statusCommand = {
  builder: (y: Argv<GlobalArgs>) =>
    statusBuilder(y).positional('repos', {
      array: true,
      describe:
        'Repos to read: a name under ~/Dev, or a path (default: the current one)',
      type: 'string' as const,
    }),
  command: 'status [repos..]',
  describe:
    'What to know before you start work in a repo, then its branch ledger (the default command)',
  handler: statusHandler,
};

/**
 * No subcommand: `status` of the current repo. A command of its own, because an
 * alias would take repo names too, and `repo-status plan` could then mean a repo
 * called plan (M2).
 */
const bareCommand = {
  builder: statusBuilder,
  command: '$0',
  describe: false as const,
  handler: statusHandler,
};

const reposBuilder = (y: Argv<GlobalArgs>) =>
  y
    .epilogue(REPOS_NARRATIVE)
    .option('days', {
      default: DEFAULT_SESSION_DAYS,
      describe: "Window, by each transcript's last user or assistant record",
      type: 'number' as const,
    })
    .option('root', {
      default: '~/Dev',
      describe:
        'Only list repos inside this directory; the rest are counted, not listed. `/` lists everything, including test probes in temp directories',
      type: 'string' as const,
    });

type ReposArgs = ArgsOf<typeof reposBuilder>;

const reposCommand = {
  builder: reposBuilder,
  command: 'repos',
  describe:
    'Every repo with a Claude Code session in the window: sessions, last activity, thread coverage, and its primary checkout',
  handler: async (args: ReposArgs) => {
    // LAZY for the same reason as `--sessions` above.
    const {runRepos} = await import('./views-run');
    process.exitCode = await runRepos({
      days: args.days,
      json: args.json,
      root: args.root,
    });
  },
};

const branchBuilder = (y: Argv<GlobalArgs>) =>
  y
    .epilogue(BRANCH_NARRATIVE)
    .positional('name', {demandOption: true, type: 'string' as const})
    .option('prs', {default: true, type: 'boolean' as const})
    .option('safe', {
      default: false,
      describe:
        'Only answer: is every commit of it on main or on the remote (asked now)? Exit 0 yes, 1 no, 3 unknown',
      type: 'boolean' as const,
    });

type BranchArgs = ArgsOf<typeof branchBuilder>;

/** `branch <name> --safe` (branch-safety.ts): the answer alone, never the report. */
function answerSafe(name: string, cwd: string, json: boolean): number {
  const head = resolveCommit(`refs/heads/${name}`, cwd);
  if (head == null) {
    console.error(`no such branch: ${name}`);
    return 3;
  }
  const main = detectDefaultBranch(cwd);
  const baselines = main == null ? [] : readBaselines(cwd, main);
  const answer: BranchSafety = Array.isArray(baselines)
    ? proveBranchSafe({baselines, branch: name, cwd, head})
    : {
        answer: 'unknown',
        branch: name,
        detail: baselines.error,
        head,
        how: null,
        unproven: [],
      };
  writeStdoutSync(`${render(answer, json)}\n`);
  return {no: 1, unknown: 3, yes: 0}[answer.answer];
}

const branchCommand = {
  builder: branchBuilder,
  command: 'branch <name>',
  describe: 'Comprehensive commit-by-commit deep-dive on one branch',
  handler: (args: BranchArgs) => {
    if (args.safe) {
      process.exitCode = answerSafe(
        args.name,
        repoOf(args),
        args.json === true,
      );
      return;
    }
    const report = buildReport({
      content: true,
      cwd: repoOf(args),
      // The deep-dive is where the full changed-file list belongs, and it is
      // the one place a merge preview is certainly wanted. The pairwise half
      // finds no pairs on a one-branch report and says so.
      mergePreview: true,
      only: args.name,
      overlaps: true,
      prs: args.prs,
      sinceDays: null,
      // A one-branch deep-dive is not the place for repo-wide submodule state;
      // `status` is. Skipping it also keeps this command's cost proportional to
      // the one branch it was asked about.
      submodules: false,
    });
    // `branches == null` is NOT "no such branch" — the listing failed, so this
    // branch's absence from it says nothing about the branch. `emit` reports
    // that case for what it is.
    if (report?.branches?.length === 0) {
      console.error(`no such branch: ${args.name}`);
      process.exitCode = 1;
      return;
    }
    // STRUCTURED BY DEFAULT here, unlike `status`. The ledger rendering
    // deliberately summarises away the per-commit verdicts and the changed-file
    // list — which are the entire reason to run this command — so rendering a
    // deep-dive through it would answer a question nobody asked.
    process.exitCode = emit(report, args.json === true ? 'json' : 'yaml');
  },
};

const planBuilder = (y: Argv<GlobalArgs>) =>
  y.epilogue(PLAN_NARRATIVE).option('markdown', {
    default: false,
    describe: 'Render the prose dry run for a human instead of YAML',
    type: 'boolean' as const,
  });

type PlanArgs = ArgsOf<typeof planBuilder>;

/**
 * Why there is no plan, on stderr, and nothing on stdout.
 *
 * `buildPlan` returns null only when the branch listing failed, and the whole
 * point of that null is that an empty plan would have read as "nothing to clean
 * up" (home-base-qyu1.23). Printing an empty object here would put that reading
 * straight back, so the commands print the reason and exit non-zero instead.
 */
function reportNoPlan(report: RepoStatusReport): void {
  console.error(
    'no plan: the repo\'s branches could not be enumerated, so there is no branch set to plan over — this is NOT "nothing to clean up"',
  );
  for (const failure of report.enumerationFailures ?? []) {
    console.error(
      `  ${failure.what}: \`${failure.command}\` failed. ${failure.why}. ${failure.diagnose}`,
    );
  }
}

const planCommand = {
  builder: planBuilder,
  command: 'plan-experimental',
  describe:
    'ALPHA (unstable, verdicts have been wrong) — proposed cleanup as a dry run',
  handler: (args: PlanArgs) => {
    // Before anything, including the argument checks below: the banner must not
    // be something a caller can miss by getting a flag wrong.
    warnAlpha();
    // Two explicit format flags disagreeing is a mistake, not a preference to
    // silently resolve — the same reflex as `apply` refusing an ambiguous run.
    if (args.json && args.markdown) {
      console.error(
        '--json and --markdown select different renderings; pass at most one',
      );
      process.exitCode = 2;
      return;
    }
    const report = buildReport({
      content: true,
      cwd: repoOf(args),
      // The plan only ever archives BRANCHES, so submodule state would be
      // computed and then discarded. `status` is where it belongs — and the
      // same goes for the merge preview and the overlap walk, which say how
      // hard a merge would be and have no bearing on whether a branch's work is
      // preserved. Note the filters stay OFF here (`sinceDays: null`, archive
      // included): a cleanup plan drawn over a filtered branch set would be
      // silently partial, which is the one thing a plan may not be.
      mergePreview: false,
      overlaps: false,
      prs: true,
      sinceDays: null,
      submodules: false,
      // Same reasoning: a plan archives BRANCHES, so a `git status` in every
      // worktree would be run and thrown away. `status` is where that belongs.
      worktreeState: false,
    });
    if (report == null) {
      console.error('not a git repository');
      process.exitCode = 1;
      return;
    }
    const plan = buildPlan(report);
    if (plan == null) {
      reportNoPlan(report);
      process.exitCode = 1;
      return;
    }
    // YAML by default, through the SAME render() as status and apply: one typed
    // object, one schema, whatever the format (home-base-qyu1.16).
    writeStdoutSync(
      `${args.markdown ? renderPlan(plan) : render(plan, args.json)}\n`,
    );
  },
};

const applyBuilder = (y: Argv<GlobalArgs>) =>
  y
    .epilogue(APPLY_NARRATIVE)
    .option('safe-only', {
      default: false,
      describe: 'Required. Act only on branches proven safe',
      type: 'boolean' as const,
    })
    .option('include-remote', {
      default: false,
      describe:
        'Also archive proven-safe REMOTE branches (pushes archive/<name>, then deletes the original)',
      type: 'boolean' as const,
    })
    .option('yes', {
      default: false,
      describe: 'Required. Confirm the repo will be modified',
      type: 'boolean' as const,
    })
    .option(RISK_ACK_FLAG, {
      default: false,
      describe:
        'Required to execute. Acknowledges that this is alpha, that its safety verdicts have been wrong, and that --include-remote deletes remote branches irreversibly',
      type: 'boolean' as const,
    });

type ApplyArgs = ArgsOf<typeof applyBuilder>;

const applyCommand = {
  builder: applyBuilder,
  command: 'apply-experimental',
  describe:
    'ALPHA (unstable, destructive) — execute the proven-safe cleanup; modifies the repo',
  handler: (args: ApplyArgs) => {
    warnAlpha();
    // THE ACKNOWLEDGEMENT GATES EXECUTION, NOT INSPECTION (home-base-qyu1.29).
    //
    // Checked under `--yes` only, which is what makes the dry-run preview below
    // reachable without typing the flag. That asymmetry is the point: the
    // behaviour to encourage is looking before acting, and charging the scary
    // flag for a LOOK would only teach a caller to type it early, out of the way
    // of the moment it is meant to interrupt. Here the last thing typed before
    // anything is destroyed is the acknowledgement itself.
    //
    // Checked before any work is done so the refusal is immediate rather than
    // arriving after a full report and a network round trip.
    if (args.yes && !args.experimentalAcknowledgeDataLossRisk) {
      console.error(RISK_ACK_REFUSAL);
      process.exitCode = 2;
      return;
    }
    if (!args.safeOnly) {
      console.error(
        'refusing to run without --safe-only (it is the only supported mode)',
      );
      process.exitCode = 2;
      return;
    }
    const report = buildReport({
      content: true,
      cwd: repoOf(args),
      // The plan only ever archives BRANCHES, so submodule state would be
      // computed and then discarded. `status` is where it belongs — and the
      // same goes for the merge preview and the overlap walk, which say how
      // hard a merge would be and have no bearing on whether a branch's work is
      // preserved. Note the filters stay OFF here (`sinceDays: null`, archive
      // included): a cleanup plan drawn over a filtered branch set would be
      // silently partial, which is the one thing a plan may not be.
      mergePreview: false,
      overlaps: false,
      prs: true,
      sinceDays: null,
      submodules: false,
      // Same reasoning: a plan archives BRANCHES, so a `git status` in every
      // worktree would be run and thrown away. `status` is where that belongs.
      worktreeState: false,
    });
    if (report == null) {
      console.error('not a git repository');
      process.exitCode = 1;
      return;
    }
    const plan = buildPlan(report);
    if (plan == null) {
      reportNoPlan(report);
      process.exitCode = 1;
      return;
    }
    if (!args.yes) {
      // Deliberately MARKDOWN even though `plan` now defaults to YAML: this
      // preview exists to be read by the person deciding whether to type --yes.
      console.error(renderPlan(plan));
      console.error(
        `\nrefusing to act without --yes (this modifies ${
          args.includeRemote
            ? `the repository AND ${plan.remote.length} branch(es) on the remote`
            : 'the repository'
        })`,
      );
      if (!args.includeRemote && plan.remote.length > 0) {
        console.error(
          `note: ${plan.remote.length} proven-safe remote branch(es) will NOT be touched — pass --include-remote to archive those too`,
        );
      }
      process.exitCode = 2;
      return;
    }

    // Local first, and via a separate call: `executePlan` cannot reach the
    // remote group, so the network is touched only on the explicit opt-in.
    const results = executePlan(plan, repoOf(args));
    if (args.includeRemote) {
      console.error(
        `archiving ${plan.remote.length} branch(es) on the remote (push, verify, then delete)`,
      );
      results.push(...executeRemotePlan(plan, repoOf(args)));
    }
    writeStdoutSync(`${render(results, args.json)}\n`);
  },
};

/**
 * A retired command name: reachable, and reachable ONLY to explain itself.
 *
 * `describe: false` keeps it out of `--help`, so nothing advertises the old
 * name; registering it at all is what turns `repo-status plan` from yargs'
 * generic "Unknown argument" into the explanation above. `strict(false)` on the
 * builder is load-bearing — a stale caller types the flags that went with the
 * old command (`--safe-only --yes`, `--markdown`), and under the CLI's global
 * `.strict()` those unknown options would fail the parse before this handler
 * ever ran, replacing the explanation with a flag complaint.
 *
 * The message is also the epilogue, so `repo-status apply --help` — a very
 * likely next thing to type — explains itself too rather than printing usage
 * for a name that no longer works.
 */
function legacyCommand(
  name: string,
  message: string,
): {
  builder: (y: Argv) => Argv;
  command: string;
  describe: false;
  handler: () => void;
} {
  return {
    builder: (y: Argv) => y.strict(false).epilogue(message),
    command: name,
    describe: false,
    handler: () => {
      // Banner first, then the specific fix. The most actionable line ends up
      // closest to the prompt, which is the line most likely to be read.
      warnAlpha();
      console.error(`\n${message}`);
      process.exitCode = 2;
    },
  };
}

/** The shared shape: global options plus every subcommand. */
function buildRepoStatus(y: Argv): Argv {
  return (
    y
      // NO yargs `default`: it lands in `argv` like a typed flag, so
      // `status <repo> --repo .` could not be told from `status <repo>`, and the
      // flag was ignored without a word. `repoOf` applies the default.
      .option('repo', {
        defaultDescription: 'the current directory',
        describe: 'Repository to inspect',
        type: 'string',
      })
      .option('json', {
        default: false,
        describe: 'Emit the same typed object as JSON instead of YAML',
        type: 'boolean',
      })
      .command(statusCommand)
      .command(bareCommand)
      .command(reposCommand)
      .command(branchCommand)
      .command(planCommand)
      .command(applyCommand)
      .command(legacyCommand('plan', LEGACY_PLAN_MESSAGE))
      .command(legacyCommand('apply', LEGACY_APPLY_MESSAGE))
      .demandCommand(0)
  );
}

/** Mount the whole group under a host CLI (`justin-sdk repo-status …`). */
export const repoStatusCommand = {
  builder: (y: Argv) =>
    buildRepoStatus(
      y.usage(`$0 repo-status <command> [options]\n\n${TOP_NARRATIVE}`),
    ),
  command: 'repo-status',
  describe:
    'What to know about a repo before you start work in it: READ FIRST, sessions, questions, beads, and a ledger of every branch',
  handler: () => {
    // Subcommand handlers do the work; `$0` maps to `status`.
  },
};

export async function runCli(argv: string[]): Promise<number> {
  // Before yargs, which reads `--help=<value>` as "no help" and runs the
  // ledger (home-base-5igc3.115 D2). The mounted form is answered in cli.ts.
  const help = answerHelpValue({
    argv: hideBin(argv),
    summary: REPO_STATUS_SUMMARY,
    tool: 'repo-status',
  });
  if (help != null) {
    if (help.stdout !== '') writeStdoutSync(help.stdout);
    if (help.stderr !== '') console.error(help.stderr.trim());
    return help.exitCode;
  }
  // D4's identity contract, applied to the STANDALONE bin only. The mounted
  // `repoStatusCommand` deliberately gets no header of its own: it runs under
  // `justin-sdk`, whose help already carries one, and a second would print two.
  const header = helpHeader('repo-status', import.meta.dirname);
  await buildRepoStatus(
    yargs(hideBin(argv))
      .scriptName('repo-status')
      .usage(`${header}\n\n$0 <command> [options]\n\n${TOP_NARRATIVE}`)
      .version(getSdkVersion() ?? UNKNOWN_VERSION)
      .alias('v', 'version'),
  )
    .strict()
    .help()
    .wrap(helpWrapWidth(header, Math.min(100, process.stdout.columns ?? 100)))
    .parseAsync();

  return typeof process.exitCode === 'number' ? process.exitCode : 0;
}

if (import.meta.main) {
  process.exit(await runCli(process.argv));
}
