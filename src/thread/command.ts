/**
 * The `thread` yargs command group, and the `usage-now` command beside it
 * (home-base-p1uj D6, D12).
 *
 * Registered from cli.ts BY REFERENCE, the way `repo-status` is, so the top of
 * the CLI stays a list of commands rather than a list of options.
 *
 * NOTHING HEAVY IS IMPORTED AT THE TOP OF THIS FILE. Every handler
 * `await import`s its module. That is not tidiness: `time-check` and
 * `usage-check` are hooks that run on every prompt and every tool batch, they
 * are the same binary, and they pay for whatever cli.ts's eager module graph
 * pulls in. zod costs 12-13ms and lives behind this boundary — `schema.ts` and
 * `config.ts` are only ever reached from inside a handler.
 *
 * Handlers call `process.exit` with the exit code the command contracted for
 * (see report.ts: 0 recorded, 1 NOT RECORDED, 2 refused).
 */

import type {Argv, CommandModule} from 'yargs';

import {readFileSync} from 'node:fs';
import {dirname} from 'node:path';

import {helpHeader} from '../sdk-identity';
import {SDK_BIN_BY_PATH, SDK_HANDOFF_CALL} from '../sdk-invocation';
// Help text and yargs options only: the pricing code is imported by handlers.
import {
  BUDGET_ASK_NARRATIVE,
  BUDGET_DECIDE_NARRATIVE,
  BUDGET_STATUS_NARRATIVE,
  budgetStatusOptions,
  runBudgetStatusFromArgv,
} from './budget-help';
import {helpTracker, type Tracker} from './tracker-words';

const HANDOFF_SUMMARY =
  'Hand this session on: label its bead handed-off (the inbox then says 🤝), append a dated "handed off — <note>" to its notes, and print a block for the next session (title, requests with status and stage, open questions, how to resume, and the `thread request --continues` the new session runs first). With componentConfig.thread.handoff.successor on, it also starts that next session in a new tab of this cmux workspace, or refuses and says why. Needs componentConfig.thread.sessionBeads. Exit 0 handed off (and the successor started) · 1 a step failed · 2 nothing written · 3 refused by the handoff gate · 4 deferred: cmux was too slow to decide, or the beads database stayed locked, so run the same command again.';

const DEFAULT_USED_SUMMARY =
  'Mark a question as unanswered, default used (home-base-qzftf.34): run it when its timer ran out with no answer from Justin and you go ahead on its default. It closes the question at its source with the close reason `default used: <default> (no answer by <deadline>; <session bead> went ahead at <time>)` and adds the label default-used, so it leaves his inbox and `thread defaults-used` lists it. Refused, writing nothing, for a closed question, a P0, a P1, a P4, a do question, a risky-default one, a default-waits one (its default builds nothing until Justin answers, so it is never used: leave it open), one with no default, one whose timer has not run out or cannot be read, and when the session going ahead cannot be told. --dry-run writes nothing; --json prints one object: written, refused, reason, database, repo, questionBead, shownId, title, closeReason, labels, defaultText, deadline, sessionBead, usedAt. Exit 0 written or a clean dry run · 1 refused or not written · 2 usage.';

const CONTINUE_REQUEST_SUMMARY =
  'EXPERIMENTAL AND OFF (home-base-qzftf.42.1). After Justin submits answers in the Triage app, write a request that the continue-on-answers mod in that session turns into the session’s next turn, with an automated message saying what he answered. Off unless componentConfig.thread.continueOnAnswers is true in the USER config. Exit 0 written or a dry run · 1 not written (a write that failed) · 2 refused, nothing written.';

const CONTINUE_REQUEST_DETAILS = `It refuses, writing nothing, when the switch is off; when the session's Continue mod heartbeat (<threads state dir>/continue-requests/mod/<session id>.json) is missing or older than 3 minutes; when the session's questions cannot be read (the session is not in the sessions index, its questions did not load, an export could not be read or is behind, or a handoff pickup may have left questions out); and when a named question is not a question of that session closed as answered.

A blocking question still open does not refuse: the message lists it and tells the session not to go past it. Blocking: open at P0 or P1 (B1); open with an unknown priority (B2); open with a risky default, or on a P2 or P3 with riskiness unknown and a text default or an ask that does not parse, except a do or default-waits question (B3); archived without an answer at P0, P1, an unknown priority or with a risky default (B4).

The request is <threads state dir>/continue-requests/<session id>.json, written atomically: {version: 1, sessionId, questionIds, text, requestedAt, expiresAt (2 minutes on), by: "triage-app"}. The mod renames it to <session id>.claimed.json before it submits the text, so it is delivered once; a request past expiresAt is renamed to <session id>.stale.json and not delivered.`;

const DEFAULTS_USED_SUMMARY =
  'List every question whose default a session used because Justin did not answer in time (home-base-qzftf.34): the question, the default used, when, the session that went ahead, its request, and his answer when he gave one afterwards. Reads every repo the sessions index knows. --chain keeps one handoff chain’s questions, --request one request’s. Each repo that could not be read is named with why, and "No question has had its default used" prints only when every repo was read; otherwise it says how many were not (home-base-qzftf.34.2 F3). --json prints entries, indexProblem, problems, readRepos and unread (repo, path, reason). Exit 0 listed, or none · 1 a repo or the chain could not be read (named; the list may be incomplete) · 2 usage.';

const COMPACT_SUMMARY =
  'The step AFTER a compaction (home-base-13h2s.7). `--done`: answers the pending question "compacted", appends "continued by compaction #N (<trigger>)" to the session bead’s notes, and prints the fresh block and the saved note; when the compact-handoff mod said its compaction did not start, it files a P0 question asking Justin to type /compact instead. Bare `thread compact` refuses: since home-base-13h2s.7.9 a compaction is a way `thread handoff` hands off. Exit 0 done · 1 a step failed (the output names it) · 2 refused, nothing written.';

const COMPACT_NARRATIVE = `
THE KNOB. componentConfig.thread.handoff.compact, default false. It applies to every top-level session whose bead can be read, mayor or not (home-base-5igc3.68.1, 2026-12-13; until then mayor sessions only). Off, a subagent, a session bead that cannot be read, or no session bead: exit 2 and nothing is written; the message names the knob.

BEFORE. Run \`thread handoff\` as always. With the knob on it notes the bead, prints and saves the block, and writes the compaction request <threads state dir>/compactions/<session id>.json. The compact-handoff mod (home-base mods/compact-handoff) compacts the tab when the turn ends and then asks the session to run \`thread compact --done\`.

DURING. With the knob on, install writes a PreCompact hook, \`thread compact-guidance --hook\`, which gives Claude Code the guidance (templates/compaction/guidance.md) and the saved note as the summary instructions, under 9,000 characters. Its log: <threads state dir>/compactions/<session id>.jsonl.

AFTER. session-start tells the session it continued by compaction #N. Run \`thread compact --done\` then. N and the trigger come from the transcript's compact_boundary records. With nothing requested (an automatic compaction) it still records and prints, and says no question was pending.

ITERATION (home-base-ej8ag.5). With the knob on, every compaction of any session (the mod's, a typed /compact, an automatic one) counts as the next iteration: session-start appends a line to <threads state dir>/compactions/<session id>.starts.jsonl, and the next capture, or \`thread compact --done\`, moves the bead's handoff-number: up by one and sets compactions:<count> in one write, so [Cecil III-25] becomes [Cecil III-26]. \`--done\` names the number. The first prompt after it renames the Claude Code session. A compaction counts only when the session's own main transcript shows it (a compact_boundary at or after the first recorded line minus 60 seconds), so a subagent's compaction, which shares the session id, never raises the number (home-base-ej8ag.5.2). The knob off, or a trial copy, counts nothing: the knob is the off switch.
`;

const HANDOFF_NARRATIVE = `
BY COMPACTION (home-base-13h2s.7.9). With componentConfig.thread.handoff.compact on, in every session whose bead can be read, mayor or not (home-base-5igc3.68.1), and without --to: no tab opens, whatever componentConfig.thread.handoff.successor says. A session without session-role:mayor first passes the gate's chain-level checks (home-base-5igc3.68.5): the kill switch, usage, the pacing hold, handoffs in a row since Justin last typed plus this session's compactions since he last typed in it, and the spend quota; a refusal exits 3 and a deferral 4, as below, with no compaction request written. The tab-only checks (the guard, a cmux pane, live sessions) never apply, and a mayor's handoff by compaction runs no gate. It notes "handed off by compaction — <note>" on the bead (no handed-off label: this session continues), prints and saves the block, writes the compaction request the compact-handoff mod acts on when the turn ends, and exits 0 with a summary headed "Handed off by compaction". When the compact-handoff mod has not recorded that it loaded in this session, a mayor session files a P0 question asking Justin to type /compact, and the summary says so; any other session hands off in a new tab instead, as below, and its --dry-run says why. --model and --effort are refused (exit 2); --dry-run writes nothing.

THE KNOB. componentConfig.thread.handoff.successor, default false (epic home-base-mbnjv D10). OFF: thread handoff labels, notes and prints the block, exactly as before, and starts nothing; --dry-run, --model and --effort are refused (exit 2). ON, it also starts the successor, in this order:

  1. Refuses (exit 2, nothing written) without a session bead, when this session's checkout is gone, or when --session names a session other than the one it runs in.

  2. The handoff gate: the kill switch, a cmux pane, cmux reachable, usage from the hourly samples, handoffs in a row since Justin last typed, live Claude sessions on this Mac. A usage reading that is unknown (no history, a failed newest sample, or one older than usage.maxSampleAgeMinutes) does not refuse while usage.onUnknown is allow, the default: the output and the session bead say "usage unknown" instead; a reading over a ceiling still refuses, and so does a stale one whose week was over its ceiling and has not reset. A refusal still hands the session off (label, note, block printed and saved to <threads state dir>/handoffs/<session id>.md), records "handoff refused: <reason>" on the session bead, opens nothing, and exits 3. A cmux read that times out is retried, for at most 60 s across the gate and step 3. If cmux still has not answered, nothing is decided: the same writes under the handoff-deferred label, "handoff deferred: cmuxSlow" on the session bead, exit 4. A beads database that another process holds past br's wait also exits 4, as "handoff deferred: beadsLocked", with the knob on or off; a write that met the lock did not happen. Run the same command again at once, up to 3 more times.

  3. Finds this tab's pane (cmux tree, read only), hands off, and writes the block to <threads state dir>/handoffs/<session id>.md.

  4. Writes the kickoff to <threads state dir>/handoffs/<session id>.kickoff.md and opens a new tab beside this one, in this workspace and this session's checkout, running claude --permission-mode <componentConfig.thread.handoff.permissionMode> --remote-control <name> --name <name> [--model <m>] [--effort <level>] "$(command cat -- <kickoff file>)" (home-base-en116: the kickoff is read from its file, so it does not count toward the typed line's 1,000-byte limit). THE MODEL AND EFFORT (home-base-en116): the successor keeps this session's own. With no --model, the model is the one this session's newest reply ran on, read from its own transcript, so a /model switch is followed; a subagent's or an advisor's model is never taken. With no --effort, the effort is CLAUDE_EFFORT, which Claude Code sets to the current turn's effort, else the newest reply's effort in the transcript. Either one that cannot be read is not passed, so claude's own default applies, and the output's Model or Effort line says so and why; a model name is never guessed. --model or --effort names another one. A context-window variant chosen at launch (a [1m] spelling) is not recorded in the transcript and is not carried. The output, the dry run and the launch record on the session bead name what the successor was started on. <name> is "[TAG][#<n>] <session title>", cut to 80 characters: n is this session's handoff number plus 1, "[#?]" when that number cannot be established, and "[MAYOR]" goes in front when this session is a mayor session, as in "[MAYOR][HOME][#7] <session title>". The kickoff tells the successor to read the block file and to run \`thread request --continues <this session's bead>\` first, which links the two sessions and carries every open request and question over to the new one. This tab stays open.

  5. Reads the new tab's screen for up to 20 s. Claude Code's input box with no dialog means it started. A trust or permission dialog is reported with the screen, never answered.

  6. THE OLD TAB (componentConfig.thread.handoff.predecessor, default keep). keep leaves this tab running. exit (Claude Code here ends and the tab shows a tombstone) and close (the tab closes) are done later by a detached watcher, only after every check holds twice: the successor's bead links back to this one from the new tab (continues: and that tab's cmux-surface:), this session's turn has ended with nothing typed or run in it since, the tab still exists, and its screen shows Claude Code idle at an empty input box with THIS session's id in the status line as "⌗ <session id>". A status line that does not show "⌗ <session id>" means exit and close never act: after 20 minutes the tab is kept and its bead says "predecessor kept: handshake failed: screen". exit and close end everything still running in the tab, so hand off only with no background work running (no subagent, no background shell).

EXIT CODES, and what you do after each.

  0  Handed off, and the successor started. Write your final report now and end your turn. Do not keep working: the successor works in the same checkout.

  1  A step failed. The output says what WAS done: whether the session was handed off, where the block file is, whether a tab opened. Finish your report, quote that output for Justin, send the block file it names with SendUserFile, and stop. Do not run thread handoff again.

  2  Nothing was written: the message says why. Fix the call if a flag was wrong, or if it says the call ran inside the Claude Code sandbox (cmux answered Operation not permitted), and run it once more; if exit 2 comes back again, put the output in your final report and stop. Never set dangerouslyDisableSandbox for it. It is also exit 2 when a session that already continues this one is working now, or its state cannot be read: nothing was written and no tab was opened; continue in that session (the message gives its resume command), or run this again once it has stopped. A successor that has stopped does not refuse: the handoff says this session was already continued by it, and the new successor becomes the newest.

  3  The gate refused. The session WAS handed off and the refusal is recorded; nothing was opened, so no new session started and this session is still the live one. This is final: your final message is the summary the output ends with, and you send the block file it names with SendUserFile. Never paste the handoff block from the output: Claude Code cuts the middle out of a failed command's long output. Then stop. Never start a session another way: no cmux command, no claude command.

  4  Deferred: nothing was decided and nothing was opened. Run the same command again at once, up to 3 more times; at the last try, end the same way as exit 3.

RUN IT BARE, from the repository root, where node_modules is: ${SDK_HANDOFF_CALL} --note "<what the successor must know>". The sandbox blocks the cmux socket, so the call must run outside it, through Justin's global sandbox exclusion (doctor's HANDOFF_SANDBOX). Three things keep the whole call inside the sandbox even where that exclusion exists: starting it with bun (Claude Code never excludes a \`bun run justin-sdk …\` call, home-base-mbnjv.9), a \`cd X && …\` prefix, and a redirect or a $(…) (home-base-pp1vx.5). A backtick in the note does the same, even inside single quotes (measured, home-base-mbnjv.10); every other character tested is fine. If ${SDK_BIN_BY_PATH} is not in the current directory, run \`cd <repository root>\` as its own Bash call first. If it is missing at the root too (no bun install yet), say so in your final report and stop.

--to <session id> means the successor already exists: the two sessions are linked, as before, with no gate and no new tab, whatever the knob says; --model and --effort are refused with it.

--dry-run (knob on) runs the gate and the pane lookup, both read only, and prints the gate's answer, the block path, the model and effort the successor would get, the full cmux argument array, the kickoff file and the kickoff. It writes nothing and opens nothing.`;

const QUOTA_SUMMARY =
  'Show the spend quota’s numbers for one session, read-only (request home-base-ys9t7.5, D9): the mode and each limit with the config layer that set it, the session’s group (its handoff and spawn chain) with each member’s bead, title and session, the group’s latest typed line, its unattended spend per model family in $ and percent of the week, the project’s last-24-hours spend, the week percent with its source and age, the verdict for a running session and for a handoff, and the time to each spend limit at the group’s average rate. Writes nothing, enforces nothing. Exit 0 printed (an unmeasurable piece is shown as UNKNOWN with why) · 2 no usable session id.';

const QUOTA_NARRATIVE = `
WHAT EACH PART MEANS.

  Group: the sessions linked to this one by handoff labels (continues:, continued-by:) and spawn labels (spawned-by:, spawned:). Its unattended spend is every request of every member, subagents included, dated after the latest line Justin typed in any member. With no typed line, every request counts.

  Project, last 24 hours: every transcript of this repo and its worktrees, requests in the last 24 hours and after Justin's latest typed line anywhere in the project.

  Week percent: the all-models week from the newer of the statusline store's live.json (~/.local/state/claude-usage/live.json) and the hourly /usage samples (~/.local/share/claude-usage/samples.jsonl); each per-model week from the samples only. Older than componentConfig.thread.handoff.usage.maxSampleAgeMinutes is unknown.

  Verdict: fine, OVER (with each limit crossed) or UNKNOWN (with why). The week floor applies to a handoff always, and to a running session only when Justin last typed in the group more than attendedGraceMinutes ago. The mode decides what a verdict does; this command only shows it.

  Time to each spend limit: how long the group has been unattended (since its latest typed line) and when it would reach the chain limit and the project limit at its average rate since then. None when nothing was spent or the limit is already reached. The project projection ignores spend leaving the rolling 24 hours, so it is the early side.

OUTPUT. A terminal gets colour and wrapping; a pipe gets neither, and NO_COLOR turns colour off. --json prints the same report as one object.

COST. It runs br show once per group member and reads every member's transcripts and the project's transcripts from the last 24 hours: about a second or two.`;

const RESPAWN_RETIRED_SUMMARY =
  'RETIRED (epic home-base-mbnjv C3): starting a successor is now `thread handoff` with componentConfig.thread.handoff.successor on. This command prints that and exits 2, doing nothing.';

const SPAWN_SUMMARY =
  'Start a new Claude Code session in a directory you name: open a new cmux workspace there running `claude`, always in auto mode (home-base-v8z8d.3), with Remote Control when you pass --remote-control, so you can reach it from the Claude app on your phone (home-base-yukaf.7). ONLY THE HOME-BASE MAYOR STARTS SESSIONS IN OTHER PROJECTS: it refuses (exit 2, nothing opened, --dry-run included) unless componentConfig.thread.spawn.allowed is true in the repo it runs in, which only home-base turns on; anywhere else, file the work as a bead and tell Justin (home-base-11ya7.9). Try --dry-run first. With componentConfig.thread.handoff.successor on in the repo it runs in, the handoff gate runs first (kill switch, cmux, usage, live sessions). A usage reading that is unknown (no history, an unreadable one, a failed newest sample, or one older than usage.maxSampleAgeMinutes) does not refuse while componentConfig.thread.handoff.usage.onUnknown is allow, the default, as for a handoff: the session starts, the output prints a ⚠️ Usage line, and the calling session’s bead gets a "usage unknown at spawn" note. A reading over a ceiling still refuses, and so does a stale one whose week was over its ceiling and has not reset (home-base-kj353). Exit 0 opened, and claude was seen running in it, or a dry run · 1 failed: cmux did not confirm a workspace, or a workspace opened and claude was not seen running in it, so do not run it again (see EXIT CODES) · 2 refused, nothing opened · 3 refused by the handoff gate, nothing opened · 4 deferred: cmux was too slow to decide, nothing opened, so run the same command again.';

const SPAWN_NARRATIVE = `
WHAT IT DOES, in order.

  0. Refuses (exit 2, nothing opened, --dry-run included) unless componentConfig.thread.spawn.allowed is true in the repo it runs in (default false; only home-base turns it on).
  1. Refuses (exit 2, nothing opened) when the directory does not exist or is not a directory. A leading ~ means your home directory; a relative path is read from the current directory.
  2. Names the workspace "[TAG] new session <directory name>", or "[TAG] <name>" with --name, cut to 80 characters. TAG is the projectTag in that repo's justin-sdk.config.json, else the repo folder name in capitals, the same tag the inbox shows. With --continues the name also shows where the session sits in its chain: "[TAG][#2] <name>" when the session it continues is #1, "[TAG][#?] <name>" when that number cannot be established, and "[MAYOR]" in front when that session is a mayor session. The tool works these out from the beads; nothing takes them as an argument. Without --continues, where the target repo's capture names chains (componentConfig.thread.sessionBeads, nameWorkspaces and chainNames all on there) and the justin-sdk installed in that directory's node_modules can claim the name (its source defines JUSTIN_SDK_CHAIN_NAME_RESERVATION; otherwise, or when that cannot be read, it opens without the mark and a Chain name line says why, --dry-run included), the name carries the new chain's name from launch, "[TAG][Agnes III] <name>", in the workspace, the tab and the Claude app (home-base-9fp8c.2): just before step 6 it reserves the name in the chain-name registry and types JUSTIN_SDK_CHAIN_NAME_RESERVATION=<id> before claude, and the new session's capture gives that name to its session bead. A registry that cannot be read, locked or appended to opens the session without the mark, and the output says why. A spawn that fails after reserving leaves the name used. --dry-run reserves nothing: it shows <chain name> where the name goes.
  3. Refuses (exit 2, nothing written or opened, --dry-run included) when the command it would type is 1,000 bytes or more: a typed line is cut at 1,024 bytes (measured 2026-11-03), and a cut command never runs. The kickoff does not count toward that, because it is never typed. With a chain name to reserve, the check uses the longest name a reservation could give, so a real run never types more than its dry run passed.
  4. Refuses (exit 2) when cmux cannot be reached, and prints the sandbox setting that allows it (see SANDBOX HINT).
  5. With --kickoff or --kickoff-file, writes the kickoff to a file, $XDG_STATE_HOME/justin-sdk/spawn-kickoffs/<stamp>-<random>.md (default ~/.local/state/…), after cmux answered. The file is kept as the record of what the session was asked.
  6. Opens a new cmux workspace in the directory, without switching to it, running \`claude --permission-mode auto [--model <m>] [--effort <level>] [--remote-control '<workspace name>'] --name '<workspace name>' ["$(command cat -- <kickoff file>)"]\`. With a kickoff the session starts on it, byte for byte, with no keystroke; without one it opens on an empty prompt. Without --model or --effort, claude's own defaults apply: a spawn starts new work, so it does not take the calling session's model or effort the way thread handoff does (home-base-en116 D7). --effort takes low, medium, high, xhigh or max; anything else is refused (exit 2). Every spawned session starts in auto mode, whatever the repo's own settings say, like a handoff's successor; nothing turns it off (home-base-v8z8d.3).
  7. Finds the new workspace's tab (cmux tree, read only) and reads its screen for up to 20 s, the same check thread handoff makes of its successor (home-base-edf4y). Claude Code's input box with no dialog means claude started. A dialog, such as a folder-trust prompt, is reported with the screen and never answered: nothing is typed and no key is sent.
  8. Prints the workspace, its cmux id, the directory, the command and its size, the kickoff file, and that claude's input box was seen. With --remote-control it also says how to open the session from your phone. When the handoff gate let an unknown usage reading through, every outcome after the gate, failures included, carries a Usage line: "⚠️ unknown; the usage check let the spawn go on (usage.onUnknown is allow): <why>".

EXIT CODES, and what you do after each.

  0  Opened, and claude's input box was seen in the new workspace; or a dry run, which opens nothing. Tell Justin the workspace name it prints.

  1  Failed. Two different failures share this code, and the first line tells them apart.

     "cmux did not confirm a new workspace": cmux failed, or printed something other than OK <workspace>, and the line quotes it. No workspace is known to be open, but one may have opened if cmux timed out. Report the output and stop.

     "a workspace WAS opened": the workspace exists, and the output names it with its id. Claude was not seen running in it within 20 s, or it is waiting on a dialog. The output quotes the last screen, or says why the screen could not be read. Do not run thread spawn again: that opens a second session. Report the workspace it names, so Justin can find it in cmux and close it or answer it.

  2  Refused, nothing opened: the message says why. When it says cmux cannot be reached and the call ran inside the sandbox, run it once more with the sandbox disabled (see SANDBOX HINT). Report any other refusal and stop.

  3  Refused by the handoff gate, nothing opened. This is final: report it and stop. Never start a session another way: no cmux command, no claude command.

  4  Deferred: cmux was too slow to decide, nothing opened. Run the same command again at once, up to 3 more times.

REMOTE CONTROL. The session runs on this Mac; the Claude app on your phone, or claude.ai/code, is a window onto it. Open the Claude app, tap Code, and pick the session by the name this command prints. The claude process in the workspace must keep running: closing the workspace or quitting claude takes the session offline. A Mac that sleeps reconnects when it wakes.

DRY RUN. --dry-run prints the same plan, the kickoff file it would write, the typed command's size, the cmux socket it would use and the full cmux command. It writes nothing and does not touch cmux.

WHAT IT WRITES. The kickoff file (nothing deletes it) and the record of the workspace name it set. No bead.

WINDOW. With CMUX_WINDOW_ID set, the workspace goes to that window (--window). Otherwise cmux picks: its default is the window of the pane the command runs in. The output's Window line says which.

FOLDER TRUST. It reads (never edits) ~/.claude.json and warns when Claude Code has not recorded the trust dialog as accepted for that exact folder: the new session may then show a trust prompt that only the Mac can answer.

SANDBOX HINT. The Claude Code sandbox blocks the cmux socket. When cmux cannot be reached, the refusal prints the setting that allows it, {"sandbox":{"network":{"allowUnixSockets":["<socket path>"]}}}, for your Claude Code user settings. Otherwise retry the command with the sandbox disabled.`;

const STOP_OPTION_TEXT =
  'After the mark is written and printed, stop this session’s Claude process: SIGTERM from a detached child, re-checked right before the signal. The target is a process whose command line names the session (claude --resume <id>), 3 s later; or, when the session is the one this command runs in (CLAUDE_CODE_SESSION_ID), the Claude process above this command, 15 s later, so the reply lands first. A process the cmux hook store or claude agents --json maps to another session is never signalled; when either cannot be read, nothing is stopped (exit 1). The cmux pane stays open; resume with claude --resume <id>. Needs ps and claude agents (run with the sandbox off). Logged to ~/.local/state/justin-threads/session-stops.jsonl. Unverified: whether the detached child survives the Bash tool that started it; the first real /thread-archive measures it.';

const OPEN_SUMMARY =
  'Reopen every unfinished session from the last 7 days (--since, --repo and --limit narrow it) in cmux: one new window with one workspace per session, newest at the top, each running `claude --resume` in its own checkout. Sessions that are finished, already open, or untracked are not opened. Try --dry-run first. --undo closes what the latest run opened, but keeps any workspace with unsent text, Claude working, or use since the run. It exits 0 when it opened the sessions, found nothing to open, or ran dry; 1 when a step failed; 2 when it refused and opened nothing.';

const OPEN_NARRATIVE = `
WHAT REOPENS. A session reopens when all three are true:

  1. The inbox puts it in Unsent text in the input box, Needs you, To land, Stopped with work open, or Check by hand. --include answered,handedOff,doneQuestions adds those sections too.

  2. It has a session bead (it is tracked) and had activity in the window: the last 7 days unless --since or componentConfig.thread.openSince says otherwise.

  3. Nothing shows it running. thread open looks three ways: the claude processes and their command lines, cmux's hook store, and the session id on the status line of every live Claude pane.

WHAT NEVER REOPENS.

  - A session that is running now: it is listed under Already open, with the command that selects its pane.

  - Working, Done and Archived sessions, and sessions with no session bead (only counted).

  - A session whose checkout no longer exists, because claude --resume finds nothing from the wrong directory.

FILTERS. Think of thread open as a filter over your sessions, and the new cmux window as the view it shows. The plan's header names every filter, set or not.

  --since 24h|3d|2w: the window (hours, days, weeks). Default componentConfig.thread.openSince ("7d"). --days N is the same as --since Nd. Any other shape is refused (exit 2).

  --repo <name>: only sessions in that repo, by its folder name or its project tag, any case. Repeat it for several. A name that matches nothing is said.

  --limit N: at most N sessions, the first N in the reopen order (opened and moved together; see ORDER). The rest are listed under "Not opened: over the limit".

  --include-open: a session already open in another cmux window is still never resumed a second time. Its existing workspace is MOVED into the new window instead (it keeps running), so all the matching sessions sit in one place. Without the flag those sessions are listed under "Already open elsewhere", with the command that selects each pane. The whole workspace moves, its other panes (shell splits and the like) with it, and the plan says "moved with its N other panes". A session with no cmux workspace (a background worker, a terminal cmux does not own), whose workspace holds another Claude session too, or whose workspace is the one this command runs in (CMUX_WORKSPACE_ID), is never moved and says why. A move that empties a window leaves a blank workspace there, which the plan says and --undo closes again while it holds only an idle shell.

CANNOT TELL. When a live Claude pane does not show which session it holds, thread open opens nothing: that pane could be one of the sessions it would open. It lists those panes; look at them, then pass --force-unplaced to open anyway.

ORDER. Sessions are planned, opened and cut by --limit in one order: starred first (⭐, thread star), then waiting on you (an open P0 question, or 🛑 Needs you), then waiting on you to land (🛬 To land: finished work for you to approve or merge, or an open P1 to P3 question to you, which has a default), then cut off mid-turn (✂️: its last turn never finished), then the rest; newest activity first inside each, and a session whose last activity is unknown last in its group. Each session in the plan says which of these put it there, on its "Why here" line ("⭐ starred", "🙋 waiting on you: 2 P0 questions", "🛬 ready for you to land", "❓ 1 open question for you", "✂️ cut off mid-turn at 6:39pm", "🕒 last active 3 days ago"), and --json carries it as reopen {tier, text}, the tier one of starred, waiting, toLand, cutOff, recent. The threads dashboard's Dropped view and its before-the-restart grouping use the same order, and so does --restore-failed (see RESTORE FAILED).

LAYOUT. Default: one new cmux window. --per-project: one new window per project, the project with the first session in the order above first. Inside a window the sessions keep that order, the first at the top. Each workspace is named "[TAG] <session title>".

COLOURS. After a window is built, each workspace this run OPENED gets its project's colour the way cmux-arrange chooses it: from ~/.config/cmux-arrange/colors.json ($XDG_CONFIG_HOME/cmux-arrange/colors.json) "overrides" first, then "assigned", then cmux-arrange's built-in project colours unless the file's "exclude" lists that colour; with no file, the built-in project colours alone. thread open makes no new picks. A workspace moved in with --include-open keeps the colour it had: --undo moves it back but cannot restore a colour. An unreadable or invalid file colours nothing. Each of these, and a project with no colour, is said in one line and the run goes on; a colour that cannot be set is reported and never stops the run. --no-color skips colouring.

RESTORED DRAFTS. When a session it opens has unsent text stored (thread drafts lists it; <threads state dir>/input-drafts/<session id>.json), that text is typed back into the new workspace's input box, and NEVER sent: press Enter there yourself. It waits up to 30 s for Claude to show an empty input box with that session's id under it, types the text in one cmux send (no Enter), and reads the screen again to see it there. Line breaks become spaces, because a line break typed into the box would press Enter, so the text goes in on one line. It is never typed when the box already holds text or shows Claude Code's suggested next prompt, the pane shows another session, vim is in NORMAL mode, the text holds a backslash (cmux send reads \\n and \\r as Enter), a control character or a "[Pasted text #N]" stand-in, or the text's original pane is still open (then the output gives the command that selects it). Each draft not restored is printed in full under "⚠️ Draft not restored", with why: the screen could not be read, the box never appeared, the text was typed but the box does not show it, and so on. Only workspaces this run opened are typed into, never moved ones. --no-restore skips it; --dry-run says which drafts it would restore and types nothing. A restored draft keeps its text in the store, with restoredAt, restoredSurfaceId and restoredText added. It is unsent text in the box, so thread open --undo keeps that workspace open.

DRY RUN. --dry-run prints the same plan ("Would open") and opens nothing, writes nothing.

THE RECORD. Before it opens anything, a real run writes <threads state dir>/opens/<time>.json with the plan, and rewrites it after every cmux step with the ids of the windows and workspaces it made. If that file cannot be written, nothing is opened. --json prints the record. thread open --undo reads it.

UNDO. thread open --undo closes the workspaces the latest run opened (--run <time> picks another run by its record's file name). It never closes anything that run did not open. A workspace that is already closed is listed as Already gone. Every other one is checked first, and it is kept open, with the reason printed, unless all three checks pass:

  1. Nothing is typed in the input box. Unsent text keeps the workspace open, is printed in full under "✍️ Unsent text, kept open", and is saved in <threads state dir>/input-drafts/<session id>.json. A box showing only Claude Code's suggested next prompt passes, and its "Input box" line names the suggestion (thread close --help, LIMITS, says how it is told apart).

  2. Claude is not working (no spinner, no "Running…" on the screen).

  3. The session has not been used since the run opened it: its last message is not newer than the run.

  A screen that cannot be read, or a last message that cannot be read, keeps the workspace too. So does a pane that shows a different session or no session id at all, Claude with no process that can be found, and a pane whose terminal cannot be matched to its processes (even a blank one: cmux shows a blank screen for a pane that has not drawn yet). A pane where Claude never started (an idle shell prompt or a blank screen, with only the shell running on its terminal) passes.

  A workspace that passes has its Claude process stopped first (SIGTERM, up to 15 seconds to exit; the session stays resumable with claude --resume), and only then is the workspace closed. A window closes with its last workspace. The record is rewritten before the first process is stopped; if that fails, nothing is stopped or closed. --undo --dry-run runs the same checks and prints what would close and what would be kept; it closes nothing and writes nothing. It exits 1 when there is no run to undo or a step failed.

  TABS IN OLD WORKSPACES (--close-tabs, default off). Without --close-tabs, --undo names each tab a --restore-failed run opened in an old workspace for you to close by hand, and exits 1 (see RESTORE FAILED). With thread open --undo --close-tabs it closes those tabs itself, one at a time, through thread close --tab's checks (thread close --help, TABS): the run's session must be on exactly the tab the run recorded, shown on its screen with nothing typed, Claude not working, its Claude process the one that names the session, a terminal no other tab reports, a screen that is not blank, a tab that is not pinned, and no use since the run. A tab that fails a check is kept, with why. A tab that is now the only one in its workspace is kept and named for closing by hand: the run did not open that workspace, and closing its last tab would close it. A tab whose uuid was not recorded is named for closing by hand, as without the flag. Nothing else in that workspace is touched: not the tab whose restore failed, not any other tab. Each tab's Claude is stopped first (SIGTERM, never anything stronger), and only then is the tab closed with cmux close-surface naming both the tab and its workspace; a resume command is written to <threads state dir>/closes.jsonl first, as thread close does, and the record is rewritten before the first stop and after each tab. A close cmux refuses after the stop is reported as STOPPED with the resume command, never as closed, and so is a close cmux answers OK while the tab stays listed, or while its tree cannot be read, for 5 s (thread close --help, TABS). --undo --close-tabs --dry-run shows what it would close.

RESTORE FAILED. thread open --restore-failed opens a different set: every session whose old tab came back after the last restart without its Claude. It covers two of the states thread inbox --before-restart lists: "restore failed" (the old tab is a plain shell showing cmux's restore error) and "shell in tab" (the old tab is a plain shell with no error shown, or a shell prompt on a tty another tab's Claude holds; the session itself does not run there, or it would be "running again"). No other state is opened: not restored, another session, unknown and running again are left out. The output keeps the two apart: a count line for each, the state of each session's old tab, and in --json counts.byState and a state on every planned, skipped and opened entry. Each opens as a NEW tab of the workspace it was in, beside the old tab, running cd <checkout> && claude --resume <id>, in the reopen order (see ORDER; each says why on its "Why here" line, and --limit keeps the first N), with --focus false so nothing jumps to the front. The old tab is never typed into, sent to or closed. A session whose old workspace no longer exists opens in a new workspace instead. The same checks as above apply: a session running again, one whose checkout is unknown or gone, and one marked done, archived or handed off are skipped and said why; a live Claude pane that cannot be placed refuses the run unless --force-unplaced; ps is read again right before each open. One with no inbox row, or no session bead, is only listed. The restart record decides which sessions qualify, so --since and --days do not apply; --repo, --limit, --dry-run and --json do, and every other flag is refused. Stored drafts are not typed, and nothing is coloured. The first open that fails stops the run. The record is written the same way, with each open under "tabs". thread open --undo closes a new workspace it made, with the checks above, and does not close a tab it opened in an old workspace: closing that workspace would close the other tabs there. It names each such tab instead, for you to close by hand. thread open --undo --close-tabs (default off) closes each such tab itself, one at a time, with thread close --tab's checks (see UNDO, TABS IN OLD WORKSPACES).

RUNS AS A VIEW. A filtered thread open makes a window appear (for example thread open --repo audio-journal-1 --include-open: all of that repo's unfinished work in one new window), and thread open --undo --run <stamp> makes it disappear again: what it opened closes, what it moved goes back. thread open --list prints every recorded run with its stamp, filters, counts, whether it was undone, and the command that undoes it. --list reads the records only: no cmux, no ps.

SANDBOX. The Claude Code sandbox blocks the cmux socket and ps. Run it from a terminal, or with the sandbox disabled.`;

const CLOSE_SUMMARY =
  'Close the cmux workspaces you name, by uuid (from cmux tree --id-format both) or workspace:N, or by the session they hold (--session <id>). Each one is checked first and kept open, with the reason printed, unless nothing could be lost; its Claude process is stopped before the workspace closes, and a resume command for it is written down first. Try --dry-run first. With --all-except it takes every workspace except the ones that matter (see ALL EXCEPT), and only looks unless --apply is given. It exits 0 when done (kept workspaces included), 1 when a step failed, 2 when it refused and touched nothing.';

const CLOSE_NARRATIVE = `
THE CHECKS. Every pane of the workspace is read, and the workspace is kept open unless every pane passes all of these:

  1. Nothing is typed in the input box. Unsent text keeps the workspace open, is printed in full under "✍️ Unsent text, kept open", and is saved in <threads state dir>/input-drafts/<session id>.json. A box showing only Claude Code's suggested next prompt passes, and its "Input box" line names the suggestion (see LIMITS).

  2. Claude is not working (no spinner, no "Running…" on the screen).

  3. The screen can be read, and the pane's terminal is known and no other pane reports it.

  A tab can also show the terminal number it had before cmux last restarted: cmux puts back each tab's old number and replaces it only when the tab's new shell reports one. cmux's copy of the layout it restored at launch (session-com.cmuxterm.app-previous.json in cmux's Application Support folder) is read on every check: a tab listed there with the same number it shows now is kept as "tty unchanged since the cmux restart", and no process on that number is taken for its own. Its shell may have reported that same number, or may never have reported, and nothing cmux shows tells the two apart, so whether the number is still that tab's terminal cannot be told. The reason names the tab, and any tab that reported that number since the restart; closing the first in cmux by hand lets the other be checked. When that file cannot be read, or is missing, every terminal tab is kept as unknown, naming the file and the error: which tabs cmux restored cannot be told without it (home-base-ruaep.1).

  A browser or markdown tab is not a terminal and holds no process, so it cannot hold a Claude: its screen is not read (cmux refuses to read it), and it is never a reason to keep a workspace or a tab. Any other tab whose screen cannot be read still keeps it. A workspace holding only browser or markdown tabs is kept, since it holds no Claude to stop: close it in cmux by hand (home-base-v8z8d.2.3).

  4. The status line under the input box shows which session the pane holds (⌗ <session id>), and the Claude process on that terminal names the same session, on its command line or in the cmux hook store.

  A workspace holding more than one Claude session or more than one Claude process is kept, and so is a session whose resume command cannot be built from its transcript. A pane where Claude is not running passes only when it shows a drawn idle shell prompt with only a shell running on its terminal. A pane with a blank screen, or whose terminal runs no process at all, keeps its workspace as unknown, in the plan and again right before the close: neither shows what runs in it (home-base-kwand.20). These are the checks thread open --undo uses, minus its "used since the run" check: a named close has no run to compare with.

  A pinned workspace is kept, with the reason "pinned", and its Claude is never stopped: cmux refuses to close a pinned workspace. So is one whose pinned state cmux tree does not report ("pinned?"). Unpin it in cmux to close it (home-base-kwand.13). With --tab, one tab of a workspace that has other tabs closes even when the workspace is pinned: cmux checks a pinned workspace only when the whole workspace closes (read in cmux's source on 2026-11-19, not measured). A pinned TAB is kept instead, with the reason "pinned tab", and its Claude is never stopped: cmux refuses to close a pinned tab. So is a tab whose pinned state cmux's saved session file (~/Library/Application Support/cmux/session-com.cmuxterm.app.json) does not show ("pinned?"). Unpin the tab in cmux to close it (home-base-kwand.28).

THE RECORD. Before the first Claude process is stopped, one line per workspace that passed is appended to <threads state dir>/closes.jsonl: when, the workspace and window, the session, its title, repo and checkout, its Claude pid, and its resume command (cd '<checkout>' && claude --resume <id>), with outcome "closing". If those lines cannot be written, nothing is stopped or closed. After each workspace, one more line gives its outcome: closed, kept (with why), or failed. The resume command is printed for every closed workspace too, so every close can be undone by hand.

CLOSING. Right before its turn, each workspace is checked again; if anything changed, it is kept. Then its Claude process is stopped (SIGTERM, up to 15 seconds to exit, never SIGKILL; the session stays resumable), and only then is the workspace closed. A window closes with its last workspace, and the output says so.

  If cmux still refuses the close, the workspace is listed under Failed with cmux's reason in plain words, and never as closed. When its Claude was already stopped, its Claude line says STOPPED and the workspace is still open with no Claude in it: resume the session with its Resume command. A Claude still running when the 15 seconds end is counted the same way, and its line says SENT SIGTERM: it may exit moments later and leave the same. thread close never passes --force to cmux.

NEVER CLOSED. The workspace this command runs in (CMUX_WORKSPACE_ID): naming it refuses the whole run, and nothing is touched. A --session that no live Claude process holds, that runs outside cmux, or that shows in more than one workspace refuses the run too. A workspace that is not open is listed under "Not found"; the others still go ahead.

TABS (--tab, home-base-v8z8d.2.1). A handed-off session and its successor usually share one workspace as two tabs, and a workspace holding two sessions is always kept whole. --tab closes only the one tab holding each named session, with close-surface --surface <uuid> --workspace <uuid>, and never close-workspace while the workspace holds other tabs. Before anything is signalled, all of these must hold, or the session is kept with the reason printed:

  1. Exactly one live workspace holds the session, and exactly one claude process names it, on its command line or in the cmux hook store.

  2. That process's terminal is on exactly one tab, in that workspace; no other tab reports the same terminal, and that tab, and every other tab in the workspace, shows a terminal number other than the one cmux restored for it at its last restart (THE CHECKS, after 3). (A bead's cmux-surface label is never trusted: after a /clear or a resume that tab may hold another session.)

  3. That tab passes checks 1 to 4 above, its ⌗ line shows the requested session, and its claude process is the one that names it. The workspace's other tabs are only read, to prove none shows the session too; they are not checked, signalled or closed. A browser or markdown tab among them is not read: it holds no process, so it cannot show the session (home-base-v8z8d.2.3). Any other tab whose screen cannot be read keeps the session.

  4. Both ids are uuids. A missing or malformed surface or workspace id keeps the session, since cmux's own --surface is optional.

  When the session's tab is the only tab in its workspace, the whole-workspace checks run and the workspace closes, and the output says so. The record, the re-check right before each close, SIGTERM only with 15 s to exit, and the kept-open tab when Claude does not exit are as above. cmux answering OK to a close is not taken as proof: after the closes the cmux tree is read until each closed tab has left it, for up to 5 s. A tab cmux still lists then, or whose leaving could not be seen because the tree could not be read, is listed under Failed (step verify), never as closed; closes.jsonl gets one more line for it, failed: verify, after its closed line; and the run exits 1. A session no live process holds is listed under "Not found", and the command's own tab (CMUX_SURFACE_ID) is kept, as is the only tab of the command's own workspace (CMUX_WORKSPACE_ID); none of these refuses the run. Run inside a cmux workspace (CMUX_WORKSPACE_ID set) without CMUX_SURFACE_ID, --tab cannot tell its own tab apart, so it refuses the run and touches nothing.

HANDED OFF (--handed-off). For each session a live Claude process holds, reads that session's own session bead, in every repo, through the sessions index (the way the inbox does): the index names the bead and its beads database, and the bead is read from the beads export of that database and of every other one the index names for the session, closed beads included. It selects each session whose bead has the handed-off label, a continued-by: label (a successor picked it up), and exactly one sid: label naming that session. Each is added as if named with --session, and every check still applies. A session whose bead cannot be read (no index entry, a corrupt index line, an export that cannot be read, the bead missing from its export) is kept, never selected; an unreadable sessions index refuses the run. The selection is printed with each bead id, title, repo and successor bead, and every live session not selected is listed with its tab and why. Use it with --tab: without --tab, each selected session's whole workspace is the target, as with --session.

LIMITS (measured 2026-10-22 on Claude Code 2.1.308, and read in its code back to 2.1.289):
  - The screen is read as plain text, without colours. Claude Code can draw a suggested next prompt, dimmed, in an EMPTY input box after a turn ("❯ push main"); pressing Enter on it sends nothing. On screen it looks exactly like typed text. Check 1 tells them apart only by the line under the box: while nothing is typed, Claude Code ends it with "← N agents", and drops it as soon as anything is typed. A box whose text has that line under it passes check 1, and nothing is stored for it.
  - Without that "← N agents" line (no agents running, or a Claude Code version without the hint) a suggestion cannot be told from typed text: it keeps the workspace open and is stored as unsent text.
  - cmux can refuse a close with "Workspace has a running process; retry with --force" even when every tab holds only an idle shell (measured 2026-11-18 on cmux 0.65.2: 4 workspaces, 9 tabs, each tab's shell in the foreground with no child process). cmux decides it from a per-tab shell state that its shell integration reports, and no read-only cmux command shows that state, so --dry-run cannot predict it. Such a workspace is listed under Failed with that reason (home-base-kwand.13).

--dry-run runs every check and prints what would close and what would be kept and why. It signals nothing, closes nothing, writes no record and stores no draft.

AGENTS: pass --dry-run explicitly for every preview, --all-except included, although --all-except is a dry run without it. Claude Code's auto mode lets a dry run through only when the command line says --dry-run; a thread close --all-except call without the flag was refused on 2026-11-19 (home-base-ruaep).

ALL EXCEPT (--all-except, home-base-kwand.7). Every workspace in every cmux window is a target, except the ones kept below. It is a DRY RUN BY DEFAULT: without --apply it closes nothing, signals nothing and writes nothing, and prints what would close, what is kept and why, and the counts. --dry-run is accepted and means the same; an agent passes it anyway (see AGENTS above). Each workspace is kept, with every reason printed and counted once under the first of these:

  1. The workspace this command runs in (CMUX_WORKSPACE_ID). Outside cmux, where that cannot be known, --all-except refuses.

  2. A session marked ⭐ or with any other mark, on any session of its handoff chain.

  3. A session working now: its screen shows Claude working, or its last turn has not finished and its newest record is under 15 minutes old.

  4. Unsent text in an input box (stored as above when --apply runs).

  5. An untracked session (no session bead): nothing would let you find it again.

  6. A session active within --keep-active (default 24h; 30m, 24h, 2d, or 0).

  7. A workspace named with --keep, by uuid, workspace:N, a session id or a session bead id. A --keep value that matches nothing open refuses the run.

  8. Every check above (THE CHECKS): pinned, a shared tty, an unreadable screen, more than one Claude, and the rest.

  A fact one of these needs that cannot be read (a session's marks, its activity, whether it is working) keeps the workspace as "unknown", never as unmarked or idle; an inbox that cannot be read at all refuses the run. A workspace with no Claude session goes through THE CHECKS alone and closes when every tab holds an idle shell. The sessions are read from the inbox with no age window, so a session idle for months is still known.

  A shared tty (two tabs report the same terminal) keeps the workspace, and each workspace kept for it prints how to close it by hand. A shared tty exists because one tab reports a stale terminal, so the processes on it may be another tab's, and which tab they belong to cannot be proven. When one of the two tabs shows the number it had before the cmux restart (THE CHECKS, after 3), both reasons name that tab and the tab that reported the number since, and the first is never let through. --close-shared-tty (with --all-except only) lets such a tab through, and only when all three hold: at least one process runs on that terminal and every one is a login or an idle shell; the tab's own screen shows an idle shell prompt, not a blank screen; and every live Claude process was placed in a workspace. The workspace's other checks still apply.

  A tab whose terminal runs no process at all keeps its workspace as unknown, whatever its screen shows (a blank screen or an idle prompt), with or without --close-shared-tty, in the plan and again in the re-check right before each close. A live terminal always runs at least a shell, so that terminal report is stale and what runs in the tab cannot be checked.

  A tab whose screen is blank keeps its workspace as unknown, whatever runs on its terminal, with or without --close-shared-tty, in the plan and again in the re-check right before each close. cmux shows a blank screen for a tab that has not drawn yet, so a blank screen does not show what runs in the tab. (A named close keeps it too, since home-base-kwand.20.)

  A live Claude process that cannot be placed in any workspace (no session named for it, or it runs on a terminal no single tab reports, even when another process of the same session is in a tab) could be running behind a tab whose evidence is weak. While one exists, every workspace with a blank tab, a tab whose terminal runs no process, or a shared tty is kept as unknown, naming the pid, with or without --close-shared-tty. The counts say how many there were.

  One exception: a Claude process on a shared tty counts as placed when its session is placed in a workspace that holds one of the tabs reporting that tty. Every tab reporting that tty is still kept as a shared tty, since a Claude runs on it. A Claude on a terminal no tab reports, or whose session is in no workspace with a tab reporting its tty, still counts as unplaced. The Unplaced count line names the pids this exception placed.

  A workspace kept as unknown says why on its "Kept as" line: "a fact could not be read"; "a Claude process could be running here unseen" (a Claude placed in no workspace, as above); "no process runs on the terminal a tab reports, so what runs in that tab cannot be seen"; or "a tab shows a blank screen, so what runs in it cannot be seen". When a workspace has more than one, the line names the first. --json keeps the kind unknown for all four and names the first in unknownCause: unreadFact, unseenClaude, noProcessTty or blankScreen.

  If CMUX_WORKSPACE_ID names no workspace in the cmux tree (a stale id after a restore), --all-except refuses, since its own workspace could not be kept.

  With --apply, it first runs thread tabs record, so the tab set before the close is on record, and refuses with nothing closed if that fails. This record runs even when the hourly recorder is switched off (componentConfig.thread.tabRecord false). Then every workspace not kept closes exactly as a named close does: the record, the re-check right before each close, SIGTERM, close-workspace. The plan says how old cmux's saved session file is, since the tab record reads that file.

  The re-check right before each close also reads that workspace's sessions again from the inbox (only those sessions, so it takes well under a second): a session starred, marked, active within --keep-active, working, or untracked since the plan keeps its workspace, and a session whose facts cannot be read again keeps it as unknown.

  --apply also refuses, with nothing closed, when cmux tree and cmux's saved session file list a different number of workspaces: a tree missing a workspace would leave it unchecked. The dry run prints both numbers. cmux rewrites the file from time to time, so run it again in a minute.

  cmux may still refuse a close with "Workspace has a running process" when every tab holds an idle shell: no read-only check can predict it (see LIMITS). Such a workspace shows under "Would close" in the dry run and under Failed after --apply. --force is never passed.

  Refused, exit 2, nothing touched: --all-except with workspaces, --session, --tab or --handed-off; --apply, --keep, --keep-active or --close-shared-tty without --all-except; --apply with --dry-run; a --keep-active that is not a duration; a CMUX_WORKSPACE_ID that names no open workspace.

SANDBOX. The Claude Code sandbox blocks the cmux socket and ps. Run it from a terminal, or with the sandbox disabled.`;

const PREPARE_NARRATIVE = `
Run this BEFORE writing a report. It prints, in order:

  THREADS: ENABLED | DISABLED | SANDBOX DENIED   ← branch on this line
  this session's thread bead (or "none yet")
  every OPEN ask, with Justin's answers verbatim
  the facts the report will attach (you type none of them)
  the payload skeleton, and where to write it

DISABLED means the knob is off — fall back to the plain text status report.
SANDBOX DENIED names the two paths to allowlist and exits 0; fall back too.`;

const START_NARRATIVE = `
Creates the thread bead BEFORE any report, status in_progress, titled
"(untitled) <repo> session <id>" and noted "no report yet", so a session that
never reaches its status report is still visible on the board.

You rarely need it by hand: \`thread capture\` creates the same bead on the
session's FIRST PROMPT. Nothing creates one at SessionStart, so a session that
is opened and never prompted leaves no thread.

It is the same upsert \`thread report\` uses: keyed on metadata.sessionId, so the
first report REWRITES this bead rather than creating a second.

Needs componentConfig.thread.enabled (default false).
componentConfig.thread.startOnSessionStart is DEPRECATED and changes nothing.

--hook is RETIRED and INERT: it exits 0 and does nothing, so the SessionStart
entry older installs carry stops creating threads with the SDK pin bump alone.
Re-running \`justin-sdk add thread-hooks\` (or \`install\`) removes that entry.`;

/**
 * Kept HERE rather than imported from backfill.ts on purpose: nothing heavy is
 * imported at the top of this file (see the header), and backfill.ts pulls in
 * bd, git, the schema and the transcript reader.
 */
const BACKFILL_NARRATIVE = `
READS   every ~/.claude/projects/<project>/<uuid>.jsonl, one level deep.
        Subagent transcripts (agent-*.jsonl, and <uuid>/subagents/) are skipped
        — a subagent is not a session. READ ONLY: nothing under
        ~/.claude/projects is ever written, moved or deleted.
WRITES  a thread bead for every session that has none, status OPEN with
        metadata.source=backfill, plus ONE git commit of ~/Dev/threads per run.
        AND rewrites <state dir>/messages/<sessionId>.jsonl for every session in
        the window — every prompt (including ones queued mid-turn) and every
        message Claude yielded at a Stop, from the transcript — keeping every
        line \`thread capture\` logged whose text the transcript does not have.
        Local only; never committed.
NEVER   touches a CLOSED thread, and never touches the title, description, notes
        or status of a thread a real session created — for those it fills in
        ONLY the verbatim messages they never had, and only when those are
        missing or the transcript has moved on since. A thread labelled
        source=backfill counts as its own only while reportCount is 0,
        reportedAt is null and the description still starts with the backfill
        marker. One that carries a report is relabelled source=report, body
        untouched; one it cannot read is left alone. Each is named under note:.

A session's last activity is the LAST RECORD'S TIMESTAMP inside the file, never
the file's mtime: resuming a session in cmux touches the file without adding a
record. \`claude -p\` runs (transcript entrypoint sdk-cli, which \`thread capture\`
skips live too) and sessions with nothing Justin actually said (hook-only runs)
are counted and reported, never imported: no bead, no message log. A transcript
with no timestamp on ANY record can be placed neither inside nor outside the
window: it is skipped, named under a \`note:\` line every run, and is NOT a run
failure.

Idempotent: run it as often as you like. A second run with no new transcript
activity writes nothing. \`thread board\` hides what this creates; \`--all\`
shows it.`;

/**
 * `thread merge-duplicates --help` (home-base-zati3.2, D3). Kept HERE for the
 * same reason BACKFILL_NARRATIVE is: merge-duplicates.ts pulls in bd and git.
 */
const MERGE_DUPLICATES_NARRATIVE = `
WHAT IT DOES: finds every thread bead whose metadata sessionId is the session given, closed ones included. With fewer than two there is nothing to merge. With two or more it picks the one to keep, and merges every other one away.

WHICH ONE IT KEEPS, by proof and never by guess: a bead that thread backfill wrote and nobody reported onto (source=backfill, reportCount 0, reportedAt null, the backfill marker on its description) may be merged away; any other bead may not. When exactly one bead is not of that kind, it is kept. When every bead is of that kind, the earliest created is kept. It REFUSES when two or more beads are not of that kind, when the ownership of any bead cannot be proven, when a bead to merge away has a child bead in any status, and when the session is private.

WHAT --yes WRITES, per bead merged away, in this order: (1) its full bd show record to <threads state dir>/merged-duplicates/<bead id>-<UTC stamp>.json, for every such bead before any bd write; a failed save writes nothing to bd; (2) bd close, with a reason naming the kept bead and the session, skipped when already closed; (3) metadata sessionId null, plus mergedInto, mergedSessionId and mergedAt, so exactly one bead carries the session in any status, which is what thread backfill counts. Then one commit of the threads repo, with the configured push, and a check that exactly one bead carries the session. Nothing is ever deleted. Running it again after a failure is safe; after a merge it says there is nothing to merge.

Exit codes: 0 merged, nothing to merge, or the dry run was shown · 1 a bd read or write, the save, or the final check failed (the output says what was and was not written) · 2 no session id, or not a session id · 3 refused (no keeper can be proven, a child bead, or a private session), nothing written.`;

/**
 * Kept HERE for the same reason BACKFILL_NARRATIVE is: search.ts pulls in bd,
 * the board and the archive reader, and nothing heavy loads at the top of this
 * file.
 */
const DRAFTS_NARRATIVE = `
WHAT IS STORED: one file per session, <threads state dir>/input-drafts/<session id>.json, holding the latest unsent text seen in that session's input box, when it was seen, which pane, and what saw it (scan, thread open --undo, or cmux-arrange --older-than refusing a close). When newer, different text replaces unsent text that was still live, the earlier text is kept in the same file under "previous" (the last 20). Sent messages are never stored here.

SCAN, read-only on cmux (it writes only that store):
  1. Reads every pane's screen and keeps the Claude input boxes.
  2. Places each one in a session by the "⌗ <session id>" your status line shows under the box, else by the claude process on the pane's tty. A pane it cannot place is listed under "Unplaced panes" with why, and nothing is stored for it.
  3. Text in the box is stored, unless the store already holds exactly that text. An empty box clears the stored draft only in the pane the draft was seen in, or once that pane is gone. A stored draft whose pane is gone (no pane shows its session, and the pane it was seen in is no longer in cmux) is cleared by the second scan in a row that finds it so; "thread drafts dismiss <session id…>" (x in the threads dashboard) clears one at once. Cleared text stays in its file. Text equal to the newest message you sent in that session (spacing ignored) is still in the box, so it is stored too, marked sentMatch, and its card says "(the same as your last sent message)". A stored draft whose pane is gone is cleared as sent when that session's newest sent message equals it (a sentMatch draft: only a message sent after it was seen).
  The threads dashboard runs it before loading, and the hourly hook below runs it once an hour.

THE HOURLY SCAN (home-base-fmf1n, 2026-11-15), behind componentConfig.thread.draftsScanHook (default false; set it false in the repo's justin-sdk.config.json to turn it off):
  - "thread drafts hook" runs on every prompt and every turn end (UserPromptSubmit and Stop). The first one of each wall-clock hour, in a session inside cmux (CMUX_SOCKET_CAPABILITY is set), claims the hour with a file in <threads state dir>/drafts-scan/claims/ and starts "thread drafts scan --trigger hook" detached; every later one that hour does nothing. It prints nothing and exits 0 whatever happens; --explain says what it decided on stderr.
  - Why a hook: cmux lets in only processes it started or that carry its capability variable, so the launchd chores agent that used to run this scan was refused on every tick from 2026-10-19. A hook's detached child inherits the variable.
  - A hook-started scan stops itself after 2 minutes and records timed-out.
  - Every scan, by hook or by hand, appends one record to <threads state dir>/drafts-scan/runs.jsonl: when it started and ended, what started it, the outcome (scanned, unreachable, failed, timed-out), the exit code, the counts and the error. The chores board ("unsent-drafts scan") judges the hook-started runs in that log only: failed when two hook runs in a row were not scanned, or when home-base sessions were active in two whole hours after the last hook run started (whatever its outcome) and no hook run followed; idle time is fine. One failed hook run is tolerated: the board reads ok, names the failure, and the next hook run decides, because a single scan fails when the Mac is too busy for cmux to answer in time. Scans by hand, and the dashboard's, are recorded but never judged: one refused by the Claude Code sandbox says nothing about the hook, and one that worked does not prove the hook works.
  - A scan by hand can overlap a hook-started one. That is safe: every store write is a whole-file rename, so no file is torn, and both scans write what the same screens show.

CLAUDE'S SUGGESTION (measured 2026-10-22 on Claude Code 2.1.308, and read in its code back to 2.1.289): after a turn, Claude Code can draw a suggested next prompt, dimmed, in the EMPTY input box ("❯ push main"). It is not your typing: pressing Enter on it sends nothing (Tab would insert it as real text), and it stays until a prompt is sent. The scan reads the screen as plain text, without colours, so on screen it looks exactly like typed text. What tells them apart is the line under the box: while nothing is typed, Claude Code ends it with "← N agents" ("-- INSERT -- ⏵⏵ auto mode on (shift+tab to cycle) · ← 19 agents"), and drops it as soon as anything is typed. A box whose text has that line under it counts as empty: nothing is stored, a stored draft is cleared as for an empty box (the text stays in its file), and the pane is listed under "Claude's suggestion, not your typing" with the text.

LIMITS, measured on Claude Code 2.1.302 unless dated:
  - Without that "← N agents" line (no agents running, or a Claude Code version without the hint) a suggestion cannot be told from typed text, and is stored as if typed. An autocomplete Claude Code draws after your cursor is stored as typed too.
  - An empty box with no suggestion shows nothing after ❯ (1,029 input boxes in 24 cmux captures, 2026-10-17), so it reads as empty.
  - Only the visible screen is read. A draft taller than the screen pushes the top of the box off it, so that pane is not seen as a Claude pane and its text is not stored.
  - Text recalled into the box with the up arrow equals your last message, so it is stored as a sentMatch draft although you never typed it.

Run it with the Claude Code sandbox off: the sandbox blocks the cmux socket and ps.
`;

/** home-base-kwand.1: kept here so `--help` loads nothing heavy. */
const TABS_NARRATIVE = `
WHAT IT ANSWERS: "Where can I see a list of all the windows/sessions/workspaces that were open before the restart?" (Justin, 2026-11-17). Run "thread tabs before-restart".

THE SOURCES: cmux's own saved session files, never the cmux socket, so the recorder also runs from launchd. They are in ~/Library/Application Support/cmux/ (set JUSTIN_THREADS_CMUX_SUPPORT_DIR to read another directory):
  - session-com.cmuxterm.app.json: rewritten by cmux while it runs.
  - session-com.cmuxterm.app-previous.json and session-history/session-com.cmuxterm.app-<epoch ms>-w<N>-p<N>.json: written at a launch; the layout cmux restored. These rest on cmux 0.65.2 (2026-11-17): a missing or unrecognised launch file is named in the output, not a failure, and the hourly records answer without them.
  Only these fields are copied: the file's createdAt and version; each window's position; each workspace's id, title (customTitle, else processTitle) and directory; each tab's id (the CMUX_SURFACE_ID, stable across a relaunch), title (customTitle, else title), tty, directory, type, Claude agent kind, session id and working directory, and whether cmux would resume it. Never notifications, log or status entries, resume commands, environments or scrollback. An unknown version or a missing key is a failure that names the file and the key.

record: reads the files and appends to <threads state dir>/tab-records/ (default ~/.local/state/justin-threads; never the pushed threads repo). Record kinds:
  - hourly: the live file's tab set (in hourly-<local date>.jsonl).
  - unchanged: a small line when the live tab set equals the newest full record of the same day.
  - failed: the live file could not be read or parsed; carries the reason. Exit 1.
  - launch: the layout cmux restored at a launch, recorded once per launch (launches.jsonl).
  Every record keeps the FILE's createdAt and when it was recorded. Every tab also keeps its last-known Claude session id, carried forward by tab id from earlier records, apart from the id this file holds: cmux drops a tab's id after a failed restore. Records older than 60 days are pruned, never the newest launch record. The hourly chores job thread-tab-record runs it.

before-restart: "the restart" is the later of the last Mac boot (sysctl kern.boottime) and the last cmux launch (the running cmux process's start time, checked against the launch records; the newest launch record when ps cannot be read). What was open before it is chosen by the FILE's createdAt: cmux's launch record of that launch; else the newest of the recorded tab sets and the live file that cmux saved before the restart (after a boot, cmux's last save before shutdown can be newer than the last hourly record; on a tie the record is used). It says which source it used and how old it is, then lists window, workspace and tab, each tab with its Claude session id ("carried forward" when only an earlier record had it). Writes nothing.

OFF SWITCH: componentConfig.thread.tabRecord (default true). False: record says it is off, writes nothing and exits 0; before-restart still reads what was recorded.

Run both with the Claude Code sandbox off: it denies writes to the state dir, and sysctl and ps for the restart time.
`;

const MESSAGES_NARRATIVE = `
WHICH SESSIONS  The handoff chain: sessions linked by continues: / continued-by:
        labels on their session beads. Spawned sessions are not part of it.
        Without --chain, the current session and every one before it; with
        --chain, every session of that chain.
        --sessions <n>: only the n sessions ending at the current session, or
        at the one --chain names, oldest first. A chain with fewer says how
        many it has.

PRIVATE  A session that thread private marked, or that ran in a repo the user
        config lists in componentConfig.thread.privateRepos, is private: its
        messages are never printed or searched, with or without --sessions,
        and --context refuses them. The output names each one and counts the
        messages of his it left out. A check that cannot decide counts as
        private and says why. A private session still counts as one of the n.

WHICH LINES  Each session's message log, <state dir>/messages/<session id>.jsonl.
        A line counts as his when he typed it: not a kickoff prompt (the
        first line of a spawned session, or of a session that continues
        another when it is the handoff kickoff or the mayor's "You continue
        session bead" form),
        and not a line a machine sent (a task notification, a message another
        session typed, Claude Code's "automated notice" that a watched session
        went idle). The heading counts what was left out.

IDS     <first 8 characters of the session id>.<n>, n counting his messages in
        that session from 1 (f7a1dceb.4). --context <id> resolves one to its
        line in the log and prints the lines around it; an id it cannot
        resolve exits 2 and says why.

EXIT    0 printed messages · 1 measured none · 2 could not read: a chain
        bead, a message log or a flag. On 2 the messages it could read are
        still printed, under a line that says what is missing.

EXAMPLES
  thread messages                           this session and the ones before it
  thread messages apple tv                  his messages that mention it
  thread messages --chain Scorpio --regex 'Apple TV|tvOS'
  thread messages --context f7a1dceb.4      that message, with the replies
  thread messages --chain Scorpio --annotate --limit 5
  thread messages --chain home-base-ibm9f --sessions 3 --annotate
                                            that session and the 2 before it
`;

const SEARCH_NARRATIVE = `
SEARCHES, per session, in this order — the order decides which hit prints first
under \`Match:\`. The next two hits print under \`Match (<field>):\`, a dimmed
line counts the rest, and --all-matches prints every one (home-base-7761p.2);
the \`Also in\` line still names the other fields that matched:

  title · firstUserMessage · lastUserMessage · lastAssistantMessage
  notes (the stored report) · description
  then EVERY line of the session's message log, <state dir>/messages/
  <sessionId>.jsonl — every prompt and every final Claude message, named
  \`you · <local time>\` or \`Claude · <local time>\`
  then EVERY string in every archived report JSON under
  <state dir>/reports/<sessionId>/, which is what covers reports written before
  the verbatim messages were stored on the bead at all.

CORPUS  three reads: one \`bd list -t thread --all\` — closed threads included —,
        the report archive, and every message log. Sessions \`thread backfill\`
        recorded are in it, which is what makes a session that never reported
        findable.

CHAINS  by default the matching sessions are grouped by handoff chain: one
        block per chain, headed by its name (Scorpio) and how many of its
        sessions matched, with its NEWEST session and that session's resume
        command, then each matching session one step in. A session with no
        session bead is its own block, marked "No chain". A chain that could
        not be read, or was read only in part, says so in its block and the
        search exits 2. --limit counts chains here. --by-session prints one
        row per session instead, newest first, and --limit counts sessions.
        --chain <name|bead|session> keeps one chain's sessions, resolved as
        \`thread messages --chain\` resolves it; \`thread chain <member>\`
        lists a chain's sessions in order.

MATCHES the words you type joined into ONE phrase, case-insensitively, as a
        plain substring — except that a space matches ANY run of whitespace, so
        a phrase still matches where a dictated message put a newline in the
        middle of it. Everything else is literal: \`what?\` finds a question
        mark. --regex switches to a JS regular expression instead (the \`i\`
        flag is always on); an invalid one exits 2 with the engine's message.

EXIT    0 something matched · 1 NOTHING matched, and the line says how many
        sessions that was measured over · 2 could not search — a failed bd read,
        an unreadable archive, a bad regex, a --repo that names no known project
        (the known ones are listed) or two of them, or a --written-since that is
        not 24h, 3d, 2w or YYYY-MM-DD. 2 is never silently a 1: anything found
        is still printed, with a line saying the corpus was incomplete.

--days filters on last activity (lastActivityAt, else reportedAt, else
startedAt). A session that dates itself NOWHERE is never filtered out — an
unknown date is not proof that it is old.

--repo keeps one project's sessions: a folder name under ~/Dev or its project
tag, any case. Repeat it or comma-separate for several. A session that records
no repo is placed by where it ran, and its Repo line says "(from where it ran)".
Sessions with no recorded location at all are left out and COUNTED in a line
under the rows: any of them may belong to the project.

--written-since filters on when the matching WORDS were written, not on last
activity: a log line by when it was said, an archived report by when it was
written, a bead message by its stamp. Sessions that match only in undated text
(the title, the notes, the bead body) are left out and COUNTED in a line under
the rows.

TITLES  a v4 session is titled by its session bead (found through the
        sessions index and that repo's .beads/issues.jsonl), and its Bead line
        names it; \`thread show <bead>\` takes it. A Bead line reading UNKNOWN
        says why the bead could not be read. No Bead line: the sessions index
        records no session bead for that session.

SECTION the markdown heading the match sits under in the matched field, e.g.
        Progress in a Part 1. No Section line: no heading precedes the match.`;

const ANSWER_NARRATIVE = `
DEFAULT (--ui web): starts a server on 127.0.0.1, opens your browser, and shows
one textarea per ask on one page.

  every keystroke burst is saved to <state dir>/drafts/<threadId>/<askId>.txt
  Enter inserts a newline · Tab moves focus · neither ever submits
  Ctrl/Cmd-S opens a review panel; nothing reaches bd until you press Record
  Ctrl/Cmd-K takes an ask's stated default · Esc opens a menu, never quits
  Ctrl-C here, closing the tab, and quitting from the menu all KEEP the drafts

--classic: the original readline walk in this terminal. Keep it for the iOS
remote-control flow, which cannot reach a page on localhost.

--ui ink: measured and rejected in the spike; the command says why and exits 2.`;

const STOP_CHECK_NARRATIVE = `
Installed by \`justin-sdk add thread-hooks\` as a Stop hook. In the default mode
(enforceMode "reportShaped") it blocks exactly one case: the turn's final message
carries the report delimiters (a run of 🛑 above it and 🕉️ below it) AND this
session has archived no report since Justin's last message. The block is exit 2,
the reason on stderr, and the same reason as JSON on stdout.

With enforceMode "workTurns" (the K12 refusal experiment) it ALSO blocks a
plain-prose yield when the turn since Justin's last message ran a \`git commit\`
or lasted at least enforceMinTurnMinutes (default 20), and no report was
archived since that message. The reason names which.

It passes, silently and with exit 0, on everything else — the knob being off, a
subagent's Stop, a turn it has already blocked, a final message that is not a
report (in reportShaped), and every case where it could not measure: no
transcript, no session id, an unreadable archive, a payload that is not JSON.

Every run appends one line to ~/.local/state/justin-threads/stop-check.jsonl,
passes included; --stats counts them by action and why.

Needs componentConfig.thread.enforce, which defaults FALSE.

With componentConfig.thread.trimGuard on (default FALSE, independent of enforce),
it ALSO sends a session back once when the status block in its final message
differs from every block \`thread status\` saved for it, naming what differs. Its
results appear in --stats as trimGuardNoBlock, trimGuardMatchLatest,
trimGuardMatchEarlier, trimGuardNoSaved, trimGuardUnknown and trimGuardDiffers.`;

const CAPTURE_NARRATIVE = `
Installed by \`justin-sdk add thread-hooks\` on TWO events. It reads the hook
payload (JSON) on stdin:

  UserPromptSubmit   records the prompt as a "user" line
  Stop               records last_assistant_message (the message Claude just
                     yielded) as an "assistant" line
  anything else      does nothing

WRITES, synchronously, one JSON line
  {role, at, text, event, cwd}
to <state dir>/messages/<sessionId>.jsonl (default state dir:
~/.local/state/justin-threads). Text is verbatim and uncapped; harness noise is
stripped from prompts exactly as \`thread backfill\` strips it. The log is local:
never committed, never pushed. A repeat of the last line (a hook firing twice)
is not appended again.

THEN starts a DETACHED child (\`thread capture --apply <sessionId>\`) and returns
at once. The child finds this session's thread bead in ~/Dev/threads — or
creates it exactly as \`thread start\` would — and sets its last user message,
last Claude response, lastActivityAt and messageCount from the log's newest
lines. It never touches the title, description, notes or status of a bead a
report wrote; a bead \`thread backfill\` made moves from open to in_progress.
It commits the threads repo and never pushes. Each child run appends one line
to <state dir>/capture.jsonl — that is where a bd failure shows up.

SKIPS subagents (agent_id in the payload), \`claude -p\` runs
(CLAUDE_CODE_ENTRYPOINT=sdk-cli), messages that are empty after stripping, and
repos where the knob is off.

ALWAYS EXITS 0 and prints nothing on stdout — a prompt hook's stdout would be
fed to the model. --explain prints the decision and the synchronous wall time
to stderr.

THE ONE EXCEPTION — componentConfig.thread.sessionBeads (DEFAULT FALSE, status
report v4): the child ALSO files a \`session\` bead in the repo's own beads on
the session's first captured prompt (recorded in <state dir>/sessions.jsonl),
and on every UserPromptSubmit the hook prints ONE hook-JSON line whose context
is
  [thread] session <bead id> "<title>" · requests: <n> open, <m> done · new work → …
so Claude keeps the session in mind; you see the same line as a system
message. It reads files only (never br), so it costs a few ms.

KNOB: componentConfig.thread.capture, DEFAULT TRUE, and it needs
componentConfig.thread.enabled too. Set "capture": false in a repo's
justin-sdk.config.json to opt that repo out.`;

export function nudgeNarrative(tracker: Tracker): string {
  return `
Installed by \`justin-sdk add thread-hooks\` as PostToolUse with matcher Bash.
It speaks — one line of context, mirrored to you — only when ALL hold:

  the call is the main session's (no agent_id), the command runs git commit
      (quoted text ignored; --help, -h and --dry-run do not count)
  componentConfig.thread.sessionBeads AND .nudge are on
  the session has a session bead and NO request in progress
  it has not already spoken since your last prompt (a marker in
      <state dir>/nudge-marks/<session id>.json, keyed by that prompt's time)

The line: [thread] you committed but no request is in progress for this
session — if this is work Justin asked for, run: thread request "…"

It also warns — once per turn, its own marker in
<state dir>/nudge-marks/<session id>.last-request.json — when the command runs
${tracker} close <id…> (quoted text ignored) and that closes the LAST open request of
this session (a request of another session, or a bead that is no request,
stays silent):

  [thread] you closed the last open request in this session ("<title>").
  Before you stop: re-read Justin's first message — does everything he asked
  for exist, or is it answered in your message? If anything is missing, even a
  conditional or uncertain ask, file it: thread request "…"

When the session's beads cannot be read it says it could not check, never
that the request was the last one.

IT IS A REMINDER, NOT A CHECK. It reads ${tracker} as the command word only (not in a
comment or an echo), and skips an id ${tracker}'s output says it skipped or could not
find. It misses: a ${tracker} close with no id, an id held in a shell variable, and a
close that exits non-zero (Claude Code fires no PostToolUse hook for a failed
call, so a partial close that also closed the last request says nothing).`;
}

export function requestNarrative(tracker: Tracker): string {
  return `
A REQUEST is a bead Justin asked for: label \`request\` + \`sid:<session id>\`,
status in_progress. Run it as soon as he asks for work — one command, no form.

  thread request "fix the login bug" [--done-when "the e2e login test passes"]
      creates a task (P2) under this session's bead, in the beads DB that holds
      the session bead — whatever the current directory is.
  thread request --bead cq8f
      adopts an existing bead ("fix cq8f"): sets it in_progress and labels it.
      Never moves or re-parents it. Looked up in the session's DB, then here.
  thread request --continues <old session bead id>
      picks up a handoff: links the two sessions, adopts every open request of
      the old session, carries over its unanswered questions, takes its title
      if this session has none yet, and sets the workspace name. Run it again
      at any time: a run after a failure finishes the rest, and a run that
      finds it all done writes nothing. While a running process holds this
      session's lock (the capture hook's background run), it says so on
      stderr and waits for it, up to 90 s, then runs. Each handoff has one successor: when
      another session already continues the old one and the old one has not
      handed off again since that session was created (a /clear inside the
      successor, or a second session from the same kickoff), nothing is linked
      or carried, this session is labelled not-a-successor, and the exit code
      is 2. When the old one did hand off again after it (it was resumed and
      handed off a second time), this session is linked as its newest
      successor and takes over its work; every chain reader then follows the
      successor created last. When those times cannot be read, nothing is
      written and the exit code is 1: run it again.
      Each session has one predecessor: when this session already continues
      another one, it is refused, naming that one, nothing is written, and the
      exit code is 2. Running it for the one it already continues stays safe.

The FIRST request also renames the session to the request's title (unless
\`thread title\` already named it). Later requests never rename.

THE OVERARCHING REQUEST (home-base-jm5kg.5) is the one request whose title
describes the whole of the work, done and open, in this session and the
sessions it continues. Its title IS the session title, so it names the inbox
entry and the cmux workspace. There is at most one per handoff chain; a
successor shares its predecessor's.

  thread request --overarching "make the handoff command trustworthy"
      files a new request and marks it overarching (the work changed
      direction: the old overarching request stays a request).
  thread request --overarching --bead <request id>
      marks an existing request, or confirms the current one still fits.
  thread title "…"
      retitles the overarching request and the session together.

Marking one unmarks every other request of the chain, and titles the session.

SHORT LABELS (home-base-jm5kg.18): --short "<2 to 5 words>" gives a request the
label the cmux workspace description and name show, like a compact commit
message: on a new request, or with --bead on an existing one, with or without
--overarching. A request with none shows its title cut with "…".
\`thread title\` drops the overarching request's label, which described the old
title.

Requests are not nested: a bead filed with \`${tracker} create --parent <request id>\`
shows as a sub-item of that request.

REFUSES (exit 1) when the session's checkout is gone — it names the path — and
when this session has no session bead (the knob was off when it started, the
capture hook is not installed, or the repo has no beads workspace). --here files
in the current directory's beads instead and records that DB for the session.

When a request is finished: ${tracker} close <id> --reason "…". Your open questions to
Justin never keep it open.`;
}

const ASK_NARRATIVE = `
A QUESTION for Justin is a bead (type question, labels \`ask\` + \`sid:<id>\`),
filed in the session's beads DB. Its parent is the session bead; --to links it
to a request (else the session's only in-progress request is linked), as a
\`to:\` label — never as its parent, so an optional question never keeps a
request open. File it the moment you need the answer, then keep working: it
does not block the turn.

  thread ask "Which database should the export use?" --priority 2 \\
      --context "The nightly export reads every table." \\
      --option "Postgres: already running" --option "SQLite: no server" \\
      --recommend a --default "I use Postgres."

PRIORITY (unchanged from the status-report rule): P0 = the session stops
without the answer, so it has NO --default; P1–P3 go on with the --default;
P4 = FYI, no default needed. Options: none, or two or more. --do marks
something Justin has to do; --approve a yes/no. --risky-default labels the question risky-default when its default deletes, publishes, spends, touches a real account, or cannot be undone cheaply: no tool then restarts the session on that default. --default-waits labels the question default-waits when its default builds, changes or runs nothing until he answers ("nothing moves until you answer", "it stays off until you turn it on", "I do not run it"): such a default is never used, so thread default-used refuses the question and What to mark never names it.

TIMER (home-base-nt6em.5.3): a P2 or P3 question with a --default, not --do and not --risky-default, gets a 24-hour timer, or the one set with --timeout <N>h or <N>d (1h to 90d), counted from when it is filed. It is written on the question as the label timeout:<N>h (3d is written timeout:72h). When it runs out with no answer, a restart of the session may act on the default; set it longer when Justin needs more time to weigh in. A P1 has no timer: its session is not restarted until he answers. A P0, a P4, --do and --risky-default questions get none either.

ABOUT ANOTHER SESSION (home-base-zoaly D7): --about <session> names the session a question is about, such as "restart session X?": a claude session id, a session bead id or a chain name. For a chain name its first session bead is recorded; thread focus walks forward from it to the newest session. It is checked when the question is filed, from the sessions index and the chain-name registry, with no br read, so it works inside the sandbox; a reference that names no known session, or that those files cannot settle, is refused with exit 2 and nothing is filed. It is recorded as the label about-session:<session bead id>. Wherever the question is printed, two lines follow its title: "About the session:", with the session's title when the report has it at hand, else its bead id; and "Its tab:", the thread focus command that brings that session's tab forward when Justin runs it.

THE CHANGE IT ASKS ABOUT (home-base-5igc3.127): when a question asks Justin to approve a change, give it with --change, and a file he must read with --document. The report then prints under the question how much work it is (commits, files, lines, the start and end commit) and the command thread changes <id>, which shows him the diff.

  thread ask "Merge the new stop rule?" --approve --priority 2 \\
      --change ~/Dev/prompts:when-to-stop --default "I leave it on its branch."

It is stored as context lines, first in the list: "Change: <repo> <what> <base>..<head> (3 commits, 2 files, +49 -14)", "Pull request: <address>", "Document: <path>". Refused with exit 2, and nothing is filed: a repo, branch or commit that is not there, no merge base, a change with no differences or no commits, a document that is not a readable file, a --pr of another form or without --change, and a --context line that starts like one of the three and is not in its form. git only reads in that repo; nothing is fetched, pushed or opened.

--run (EXPERIMENTAL AND OFF, home-base-vy95a.17.1): refused with exit 2 unless componentConfig.thread.runApproved.enabled is true in the user config. It is not an approval path and no allow rule exists for it (gaps: home-base-vy95a.17.3); do not use it to act on Justin's answers. With the switch on, the question records the command as a "Run: <command>" line and is labelled run-approval; see thread run-approved --help.

PERMISSION CHECK (OFF BY DEFAULT, home-base-8etk4.1): with componentConfig.thread.permissionCheck.enabled true in the user or the repo config, a P0 whose question only asks permission to merge, push, publish or leave a worktree is refused with exit 2 and nothing is filed. The refusal says what to do instead and prints the same command with --anyway '<why this case is different>', which files the question once you replace that text with your reason: the reason becomes its first context line, and it gets the label asked-anyway. P1 to P4 and --do questions are never checked. If the switch cannot be read or the check fails, the question is filed and one line on stderr says the check did not run.

TRY CHECK (OFF BY DEFAULT, home-base-5igc3.139.1): with componentConfig.thread.tryCheck.enabled true in the user or the repo config, a P0 whose question only asks Justin to try, test or judge finished work ("Try the new …", "Open the build: does it open?", "Does the new … work?"), --do included, is refused with exit 2 and nothing is filed: trying it never blocks. The refusal says to ship it, to put what to try in the report and to go on, and prints the same command with --anyway, as above. Never sent back: P1 to P4 questions, one with --option, a sign-in, a permission, a command to run, anything that creates, deletes, moves or pays, and a question that says later work needs the result. Off: the switch false, or absent. If it cannot be read or the check fails, the question is filed and one line on stderr says the check did not run.

CHANGE CHECK (ON BY DEFAULT, home-base-5igc3.127.3): a question of any priority whose question line asks Justin to approve a change that exists already (merge or land a branch, put a rule or other text live, ship something as drafted, add lines that are written already), and that gives no --change, no --document and no --run, is refused with exit 2 and nothing is filed. The refusal prints the same command twice: with a --change for you to fill in, and with --no-change '<why there is no change to show>' for a question that has none. That reason becomes the last context line, "No change to show: <why>", on every question --no-change is given on. Work that does not exist yet (build, start, run) and --do questions are never sent back. Off: componentConfig.thread.changeCheck.enabled false in the user or the repo config. If the switch cannot be read or the check fails, the question is filed and one line on stderr says the check did not run.

REFUSED (exit 2, one line): no --priority; a P0 with --default; a P1–P3
without one; exactly one --option; --recommend naming a missing option; a
question over 200 characters (put the detail in --context); a --header over
12 characters; --risky-default on a question with no default (a P0);
--default-waits on a P0, a P4 or --do; --run
without --approve, given twice, empty, over 500 characters, or holding a
newline, a single quote, a backslash, a backtick, a tab, a run of spaces, or a
leading or trailing space; --timeout on a P0, a P1, a P4, --do or --risky-default, given twice, or not <N>h or <N>d from 1h to 90d (2160h); --about given twice, empty, or naming no known session; --anyway given twice, empty, or still holding the placeholder.

Prints the bead id and the question exactly as Justin will see it.`;

const RUN_APPROVED_SUMMARY =
  'EXPERIMENTAL AND OFF. No allow rule exists for it, and it is NOT an approval path: do not use it to act on Justin’s answers. An independent review found gaps that block any such use (home-base-vy95a.17.3). With componentConfig.thread.runApproved.enabled true in the USER config, it reads Claude Code’s transcripts for this session’s `thread ask --approve --run` call and a later typed `Q<n> yes`, and runs the command once with `/bin/sh -c`. Exit 0 ran and succeeded · 1 ran and failed · 2 usage · 3 refused, nothing ran.';

const RUN_APPROVED_NARRATIVE = `
STATUS: experimental, off by default, and gated by home-base-vy95a.17.3. No allow rule exists for it. Do not use it as an approval path, and do not ask Justin for approvals meant for it. Only the user config file (~/.config/justin-sdk/config.json) can turn it on; true in a project file is ignored.

THE CHECKS, in order. Any failure refuses (exit 3), says why in one line on stderr, and runs nothing.

  1. componentConfig.thread.runApproved.enabled is true in the user config (default false; a project file cannot turn it on). Not a subagent. The session id comes from CLAUDE_CODE_SESSION_ID only: there is no --session flag.

  2. The question is one of this session's questions, open or closed (the mayor's relay closes it before you act), an approve question with a "Run:" line byte for byte equal to --run.

  3. The ask proof, from this session's transcript under ~/.claude/projects (or a predecessor's in its handoff chain): a Bash call that starts with ${SDK_BIN_BY_PATH} thread ask or bun run justin-sdk thread ask, names --run '<command>' once outside other quotes, holds none of ; & | $ < > or a backtick or a newline outside single quotes, ran in this directory, and whose result's first line is "ask <bead id> · Q<n> · …" for this question.

  4. The approval proof, from any main transcript under ~/.claude/projects modified since the ask (subagent files are not read): a prompt Justin typed (origin human, promptSource typed or queued, not meta, not a tool result), not the first human prompt of its file (a spawn or handoff kickoff looks the same), after the ask, whose text, with every pasted block removed, names the id in the strict form: the id (Q255 or BD255, any case), an optional : or , then spaces, then yes, approve, approved, go or go ahead, then the end, the end of a line, one of . , ; ! or another question id. The LATEST such message decides, and every mention of the id in it must be in that form, so "Q255 no", "Q255 yes but wait" or "not Q255 yes?" refuse. A bare number or another id never counts. A transcript that cannot be read or parsed refuses and names the file.

  5. The question has no run-used label. Then it gets one and, if still open, is closed with "answer: yes (verified in session <sid>, <time>)". A failed write refuses.

  6. /bin/sh -c '<command>' in this directory, with the terminal's stdin, stdout and stderr. The last stderr line is "thread run-approved: ran, exit <n>".

--dry-run, bare, does checks 1 to 4, prints the transcript file and line of each proof, writes nothing and runs nothing (exit 0 verified, 3 refused). Any other spelling (--dry-run=…, --dry-run true or false, --no-dry-run) is refused with exit 2, because yargs would read some of them as "run it".

KNOWN LIMITS (home-base-vy95a.17.1 D4; the review's findings F1 to F13 are in home-base-vy95a.17.3):

  - The one-shot mark is a bead label a session can remove, so a session could run the same approved command twice.

  - Text typed into a pane with cmux send is recorded exactly like Justin's typing. The handoff rule forbids it and the guard refuses it; the permission check has the same limit. Check 4's "after the ask" keeps older ones out.

  - A message from the phone is recorded as promptSource queued with origin human (inferred from 57 records; no field proves it came from the phone), so queued counts.

  - Scheduled and loop wake-up prompts are isMeta with no origin, so they never count.

  - A command run with the sandbox off could write ~/.claude/projects. The permission check reviews such commands.

  - It proves the command equals the one in this session's own thread ask --run call. The question text Justin reads is rendered from the bead, which a session could rewrite between asking and his reading; this still runs only the command from the original ask.

  - A subagent's environment equals its parent's, and a command cannot tell them apart: the subagent refusal of check 1 holds only for a caller that passes the hook payload's agent_id, and the CLI has none.

  - The session id, the question and the handoff chain are read from the environment and the beads, which a session can change; only checks 3 and 4 come from the transcripts. So a session in the same directory could run a command Justin approved for another session's question, once.

  - thread run-approved is not in the sandbox exclusion list, so the command runs inside the Claude Code sandbox unless the session turns the sandbox off on that call, which the permission check sees.

  - The program doing the verifying is a file in the repo, which a session can change, and question numbers can repeat (findings F3 and F2). That is why no allow rule exists for it.`;

/** home-base-eoesm.3: `thread mod-report --help`'s epilogue, the contract. */
const MOD_REPORT_NARRATIVE = `
The status-report mod (home-base mods/status-report) runs this at each turn's
end; a session never runs it. Mod mode for a session is
componentConfig.thread.reportByMod on, the mod's marker
<threads state dir>/mod-reports/<session id>/loaded.json present, AND the mod
shown running at the end of the previous turn: the marker's seenAt at or after
that turn's end (the transcript's newest turn_duration before --turn-started),
and no pending.json from that turn left untaken. thread status and the Stop
hook use the same rule.

The decision, in this order:
  1. not mod mode (the knob off, no marker, or the mod
     not shown running then)                              none
     could not tell (the marker, the transcript or
     pending.json unreadable)                             failed
  2. no session bead                                      none
  3. a handoff was recorded for this session since
     --turn-started (its handoff block file's time, or a
     "handed off" note on the session bead in or after
     that minute): the handoff summary replaces it        none
  4. no thread status run of this session since
     --turn-started: a question-only turn                 none
     The evidence is pending.json first: thread status
     writes <threads state dir>/mod-reports/<session id>/
     pending.json on each of the session's own runs in
     mod mode, and one with "at" at or after
     --turn-started counts. With none, a report snapshot
     of Claude's at or after --turn-started counts. An
     unreadable pending.json with no such snapshot is
     failed. After a report or a none, pending.json is
     renamed to pending.done.json, so a later turn
     cannot reuse it.
  5. otherwise                                            report
Anything a step cannot read is failed, never none.

A report is exactly the file thread status --changes --message <answer file>
--report-file <path> writes outside mod mode, from the same code, at
<threads state dir>/mod-reports/<session id>/report-<YYYY-MM-DD-HHMMSS>.md
(this Mac's local time). Then latest.json beside it, written by rename after
the report, names it: {chars, file, sessionId, turnEnded, turnStarted,
writtenAt}. The report's snapshot is saved shown, with the turn, so the next
report compares with it.

stdout holds exactly one JSON line:
  {"kind":"report","file":"<absolute path>","chars":<n>}    exit 0
  {"kind":"none","why":"<reason>"}                           exit 0
  {"kind":"failed","why":"<reason>"}                         exit 1
A status block pasted into the answer is left out of the report, the rest of
the answer goes under From Claude, stderr says so, and the report line adds
"stripped":true.
A usage error (a missing or unreadable flag value) prints nothing on stdout,
says why on stderr and exits 2.
`;

export function statusNarrative(tracker: Tracker): string {
  return `
Run it BEFORE YIELDING on a work turn (status report v4). It prints, in order:

  SESSION BEADS: ENABLED | DISABLED   ← DISABLED: write the legacy text report
  REPORT BY MOD: ON   ← only in mod mode (home-base-eoesm:
      componentConfig.thread.reportByMod, the status-report mod's marker,
      and the mod shown running at the end of the previous turn), on plain
      thread status and on your own run with --message or --report-file: the
      steps for that mode replace Part 1; follow them, paste nothing
  ⚠️ The status-report mod did not report …, or ⚠️ Could not tell whether
      the status-report mod is running …   ← in place of that line when the
      mod loaded in this session but is not shown running: the report is
      pasted as usual, and Part 1 follows
  Part 1, ready to paste at the top of your final message: the session, its
      status, progress, repo, branch, context, your first message, the
      requests with their stages and children, the open questions, and how
      to resume it — every line generated from the beads, git, the message log
      and the transcript, never typed
  What to mark — ONLY what cannot be derived: a request whose children are
      all closed but which is still open; commits or uncommitted edits with
      no request filed; a session still titled with the first prompt's line;
      a bead this session filed with ${tracker} create or ${tracker} q that is not a request
      (adopt it with thread request --bead <id> if Justin asked for it; an
      id the call printed but did not create then is named, never offered);
      when every request is closed, each open question or filed bead that
      is still undecided — or "Nothing to mark." When stopping would leave
      ⚠️ open work, one entry per open request: close it (work done) or
      file the P0 that blocks it / hand off (not done).
      An open question of this session whose named work moved after it was
      filed gets "⚠️ Q<n> names <bead>, closed <date> …": a bead its --to
      names, or any bead id in its text with a known beads prefix, that was
      closed after the question, or is open with a stage: label and was
      updated after it. Check the question still holds, then restate it
      (thread ask) or close it. A named bead that could not be read is one
      "⚠️ Could not check …" line, never silence (home-base-5uu56.2.5).
      When a request is finished: ${tracker} close <id> --reason "…". Your open
      questions to Justin never keep it open. A change is finished when it
      exists or Justin declines it; a question when the answer is in your
      message.
  If you stop now the inbox will say: <status> — for ⚠️ open work also what
      that leads to (Justin is told to resume the session) and the way out

Part 1 ends with a line of ♒; paste from the 🛑 line through it. Repeat
reports (home-base-1rxt0.4): 🆕 before a request or question new since the
report at the end of your previous turn, 🔄 before one that changed, and an
unchanged P2 to P4 question on one line, named in a line after the questions.
A session that has shown no report yet and continues another (home-base-5igc3.4
D1) compares with the last report Justin saw from its handoff chain, once the
handoff pickup has carried its requests and questions; the first report of a
session that continues none prints every question in full (D2). --full prints
every question in full; componentConfig.thread.compactQuestions false (user
file) turns the one-line questions off everywhere. What each report showed is
kept in <threads state dir>/report-snapshots/<session id>.jsonl.

--changes (home-base-88y8m D1) prints the same Part 1 with only the new and
changed requests and questions, each in full under the number the full report
gives it, then one line per section counting the rest, and a line naming the
questions answered or closed since the last report (against a report from the
chain, only those a read shows answered or closed; any other that left gets a
line of its own, D3). With no last report it prints every item and says why.
When the last report cannot be established (D4), it says so in one line and
marks nothing; with --report-file written in the same run and the
compactQuestions knob on, P0, P1 and the questions Claude's message names are
in full and every other P2 to P4 question is on one line, else every item is
in full. The block
it prints is the one to paste, and the one the Stop hook looks for. Every
session's send step runs it (status-report-format.md).

--report-file <path> (home-base-88y8m D2) also writes the full report, the
block alone, to <path> in the same run: every item and question in full, with
the markers. Stdout still prints first. Exit 1 when the file is not written.

--message <file> (home-base-88y8m D4) puts your reply to Justin inside the
block, verbatim, as "## From Claude", after the questions and before the
footer, so the pasted block is your whole final message. It is in the printed
block, the --report-file file and the saved report, and thread show prints the
message of the newest report Justin saw, with its time. Under --changes it is
always shown. Exit 2, with nothing printed or saved, when the file cannot be
read, is empty, or holds a line made only of 🛑, of ♒ or of 🕉: such a line
would end the block early. A sentence that mentions one of them is fine.

Every question id the message names, Q131 or BD131 in any case (D5), is shown
whole: an open question of this session in Questions for you (kept there under
--changes), and any other question, of any session, this one's answered or
closed questions included, under "## Other questions the message names", with
its session, its repo and its state (open, answered with the answer, or
closed). An id that matches nothing, matches two questions, or could not be
looked up gets one line saying which.

--changes, --full, --message and --report-file (home-base-5igc3.124) also print
under each open question the link that opens it in the Triage app, or why it
has none, and first one link that opens all of them. It is one load of the
inbox, a few seconds; plain thread status does not do it. Without home-base or
the Triage app nothing is printed; a failed lookup is one line.
componentConfig.thread.triageLinks false (user file) turns it off everywhere.

The status is derived (epic D2), most urgent first: 🛑 waiting on you (an open
P0) · 🏃 working (shown by thread show, never here) · 🤝 handed off · 🧯 out
of context · ✅ done · 💬 answered (no request, no commit, clean tree) · ❔
unknown (something could not be measured — never "answered") · ⚠️ open work,
no blocker. Optional questions are counted beside it, never part of it.

Exit 0 printed (DISABLED too, unless --report-file was given) · 1 no session
bead / sessions index unreadable / the report file not written · 2 --changes
with --full, or a --message file refused.`;
}

const SHOW_V4_NARRATIVE = `
WITH componentConfig.thread.sessionBeads ON (status report v4):
  thread show [session bead | request or question id | --session <uuid>]
prints Part 1 LIVE (the same generated block thread status prints, with 🏃
when the session is running), then "Related epics:" — the nearest epic above
each request and each bead the session created with br create, with that
epic's open children (at most 15, then "N more"); "none" means it checked and
found none, "UNKNOWN" that something it needed could not be read, listed under
it — then "From Claude:" — the last message Claude
yielded, with any pasted Part 1 removed (it was stale the moment it was
pasted) — then "Your messages:", every prompt, newest last, each cut at 400
characters (--full: uncut). A request or question id is resolved to its
session through its sid: label. --messages still prints the legacy log view.
Each open question has its link into the Triage app, as in thread status
--full (home-base-5igc3.124).`;

const STAGE_NARRATIVE = `
Marks how far a REQUEST got, as \`stage:<name>\` labels on the request bead:

  thread stage <request id> tested built     marks both
  thread stage <request id> built --unset    removes one

Names come from componentConfig.thread.stages, in order (default: code-done,
tested, built, link-sent, approved); any other name is refused and the ladder
printed. Mark only what really happened: nothing below a stage is filled in.
Part 1 shows the highest stage reached and the next one.`;

const SESSION_ANSWER_NARRATIVE = `
WITH componentConfig.thread.sessionBeads ON (status report v4), this command
answers the session's QUESTION beads instead, in this terminal:
  thread answer [session bead id | session id | question id]
      walks the open questions, most urgent first: type an answer, press
      Enter to skip (it stays open), or d to take the default (not for a P0).
  thread answer --ask <question id> "<answer>"
      answers one question without a prompt. The id is the one in brackets
      in the report, such as Q131 (any case; the older BD131 still works),
      or the question's bead id. A Q id this session does not hold is
      refused, and the refusal says where the id lives. A Q with a number
      of 99 or less could be a place in a list, not an id: it is refused,
      with a question back, and nothing is written (home-base-88y8m D6).
  thread answer --ask <Q n | question bead id> --relay "<answer>"
      answers a question of ANY session, in ANY repo, at its source: that
      repo's own beads database, written by the br that repo pins. A Q id is
      looked up in every known repo's export. A bead id is looked up in the
      database of the session it was filed under, else in the primary
      checkout of the repo whose sessions use its prefix, else in that repo's
      worktrees. It prints the question, its repo and its session. The
      question is read again at its source just before the write. Nothing is
      written, and it exits 1 saying why, when the id names no question or
      more than one, a database cannot be read, or the question is already
      closed. No session is needed: the mayor relays Justin's answers this way.
      When br is stopped during the write (killed at its deadline, killed by
      a signal, or stopped at its output limit), it may already have written:
      the relay says the answer may or may not be recorded, never that it was
      not, and exits 3, which no other outcome uses. Read the question at its
      source before answering it again.
      Add --dry-run to run every step of it, the fresh read included, and
      write nothing: it prints that nothing was written, then the database,
      the question and the close reason it would write; it needs --relay.
      Add --json to print one JSON object instead of lines (written, refused,
      reason, database, repo, sessionBead, questionBead, shownId, title,
      closeReason; null where not known); it needs --relay too. written is
      null, refused false, when it may or may not be recorded (exit 3).
Each answer is the question bead's close reason, "answer: <text>".`;

/** A repeatable string flag as a list (never greedy: see the ask options). */
function repeated(value: unknown): string[] {
  if (value == null) return [];
  return (Array.isArray(value) ? value : [value]).map(String);
}

/** A variadic positional as words; yargs may hand back numbers. */
function positionalWords(value: unknown): string[] {
  return repeated(value);
}

/** Is componentConfig.thread.sessionBeads on for the current directory? */
async function sessionBeadsOn(): Promise<boolean> {
  const {resolveThreadConfig} = await import('./config');
  return resolveThreadConfig({cwd: process.cwd(), env: process.env})
    .sessionBeads;
}

export const threadCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .command(
        'prepare',
        'Preflight a status report: the knob, the sandbox, this session’s thread, its open asks and their answers, the autofilled facts, and the payload skeleton. Always exits 0.',
        (yy) =>
          yy
            .epilogue(PREPARE_NARRATIVE)
            .option('continues-from', {
              describe:
                'Thread bead id this session continues: lists ITS open asks as ones this report must disposition, and prefills continuesFrom in the skeleton',
              type: 'string' as const,
            })
            .option('continues-from-session', {
              describe:
                'The PREDECESSOR\u2019s claude session id, resolved to its thread bead and then used exactly like --continues-from. Falls back to $JUSTIN_LOOP_PREDECESSOR_SESSION_ID, which the justin-loop runner sets on a successor\u2019s dispatch. A predecessor with no thread bead is named and prepare carries on unlinked.',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Session id to prepare for (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadPrepare} = await import('./prepare');
          process.exit(
            await runThreadPrepare({
              continuesFrom: argv['continues-from'] ?? null,
              continuesFromSession: argv['continues-from-session'] ?? null,
              sessionId: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'start',
        'Create this session’s thread bead by hand, before it has reported anything. `thread capture` normally does this on the first prompt. Idempotent. Needs componentConfig.thread.enabled.',
        (yy) =>
          yy
            .epilogue(START_NARRATIVE)
            .option('hook', {
              default: false,
              describe:
                'RETIRED SessionStart hook mode: INERT — exits 0 at once, reads nothing, creates nothing, prints nothing (home-base-39co9)',
              type: 'boolean' as const,
            })
            .option('session', {
              describe:
                'Session id to start (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            })
            .option('title', {
              describe:
                'Title instead of the "(untitled) <repo> session <id>" placeholder',
              type: 'string' as const,
            })
            .option('transcript', {
              describe:
                'Transcript path, if known — skips the search under ~/.claude/projects',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadStart, runThreadStartHook} = await import('./start');
          if (argv.hook === true) {
            process.exit(runThreadStartHook());
          }
          process.exit(
            await runThreadStart({
              sessionId: argv.session ?? null,
              title: argv.title ?? null,
              transcriptPath: argv.transcript ?? null,
            }),
          );
        },
      )
      .command(
        'report',
        'Validate a report payload, archive it, upsert this session’s thread bead with its child ask beads, and print the rendered status report. Exit 0 recorded · 1 NOT RECORDED · 2 refused.',
        (yy) =>
          yy
            .option('file', {
              describe: 'Path to the payload JSON',
              type: 'string' as const,
            })
            .option('stdin', {
              default: false,
              describe: 'Read the payload from stdin instead of a file',
              type: 'boolean' as const,
            })
            // NO `.check()` HERE, deliberately (home-base-p1uj.2). A `.check()`
            // that throws is routed to the CLI-wide `.fail(reportCliFailure)`,
            // which prints a STACK TRACE and exits 1 — measured 2026-09-12:
            // four frames of yargs internals for a plain usage mistake, and an
            // exit code that says "bd failed" rather than "fix your command".
            // That contract is shared with every other command and must not be
            // changed from here (tests/cli-failure.test.ts pins it).
            //
            // So the flag combination is validated INSIDE `runThreadReport`
            // instead, where it lands on the same one-line/exit-2 path as every
            // other refusal. Exit 2 is the documented "refused, nothing was
            // written" code; a usage error is exactly that.
            .option('full', {
              default: true,
              describe:
                'Print everything: every ask, every answer, work product, beads touched, every What I did item, and the full last message. This is the default (Justin, 2026-10-07: "by default I am showed EVERYTHING"); the flag is kept so older rule text and habits still work.',
              type: 'boolean' as const,
            })
            .option('compact', {
              default: false,
              describe:
                'Print only the must-see part (P0/P1 asks and mistakes). The default until 2026-10-07; it hid answers and lower-priority asks, which is why it is now opt-in.',
              type: 'boolean' as const,
            })
            .option('continues-from-session', {
              describe:
                'The PREDECESSOR\u2019s claude session id, resolved to its thread bead and used as continuesFrom when the payload names none. Falls back to $JUSTIN_LOOP_PREDECESSOR_SESSION_ID (set by the justin-loop runner). A payload continuesFrom always wins; a predecessor with no thread bead is named and the report is written unlinked.',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Session id to report for (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadReport} = await import('./report');
          process.exit(
            await runThreadReport({
              continuesFromSession: argv['continues-from-session'] ?? null,
              file: argv.file ?? null,
              full: argv.compact !== true,
              sessionId: argv.session ?? null,
              stdin: argv.stdin === true,
            }),
          );
        },
      )
      .command(
        'stop-check',
        'Stop hook: refuse to let a session finish on a status report it cannot prove was recorded. Reads the hook payload on stdin. Exit 0 pass (silent) · 2 blocked. Needs componentConfig.thread.enforce.',
        (yy) =>
          yy
            .epilogue(STOP_CHECK_NARRATIVE)
            .option('explain', {
              default: false,
              describe:
                'Print the branch that decided and the elapsed ms to stderr. Off in hook mode, where every pass is silent.',
              type: 'boolean' as const,
            })
            .option('stats', {
              default: false,
              describe:
                'Read no payload: print how many times stop-check passed and blocked, and why, from its decision log (~/.local/state/justin-threads/stop-check.jsonl). "Has it ever kicked in?" in one command (K12).',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const stopCheck = await import('./stop-check');
          if (argv.stats === true) {
            process.exit(stopCheck.runStopCheckStats());
          }
          process.exit(
            stopCheck.runThreadStopCheck({explain: argv.explain === true})
              .exitCode,
          );
        },
      )
      .command(
        'capture',
        'Hook: record this prompt (UserPromptSubmit) or Claude’s yield (Stop) in the session’s message log, and keep its thread bead’s last messages current in the background. Reads the payload on stdin. Always exits 0. Needs componentConfig.thread.enabled; .capture defaults true.',
        (yy) =>
          yy
            .epilogue(CAPTURE_NARRATIVE)
            .option('apply', {
              describe:
                'INTERNAL — the detached child: apply <sessionId>’s message log to its thread bead. The hook starts this itself.',
              type: 'string' as const,
            })
            .option('cwd', {
              describe:
                'With --apply: the session’s working directory (for the knobs and, when the bead is created, its repo facts)',
              type: 'string' as const,
            })
            .option('explain', {
              default: false,
              describe:
                'Print the decision and the synchronous wall time (ms) to stderr',
              type: 'boolean' as const,
            })
            .option('hook-ms', {
              describe:
                'INTERNAL — with --apply: the hook’s synchronous wall time up to the spawn, recorded in capture.jsonl as hookElapsedMs',
              type: 'number' as const,
            })
            .option('line-ms', {
              describe:
                'INTERNAL — with --apply: what the hook spent building the session context line (componentConfig.thread.sessionBeads), recorded in capture.jsonl as contextLineMs',
              type: 'number' as const,
            })
            .option('transcript', {
              describe:
                'With --apply: the transcript path from the payload, which saves a search when the bead is created',
              type: 'string' as const,
            }),
        async (argv) => {
          const capture = await import('./capture');
          if (argv.apply != null && argv.apply !== '') {
            // F2 (home-base-vzwbj.4.9): no --cwd (a hand run) → this
            // directory, said in capture.jsonl.
            const cwdGiven =
              argv.cwd != null && argv.cwd !== '' ? argv.cwd : null;
            process.exit(
              await capture.runThreadCaptureApply({
                contextLineMs:
                  argv['line-ms'] != null && Number.isFinite(argv['line-ms'])
                    ? argv['line-ms']
                    : null,
                cwd: cwdGiven ?? process.cwd(),
                cwdDefaulted: cwdGiven == null,
                hookElapsedMs:
                  argv['hook-ms'] != null && Number.isFinite(argv['hook-ms'])
                    ? argv['hook-ms']
                    : null,
                sessionId: argv.apply,
                transcriptPath: argv.transcript ?? null,
              }),
            );
          }
          process.exit(
            capture.runThreadCaptureHook({explain: argv.explain === true})
              .exitCode,
          );
        },
      )
      .command(
        'nudge',
        'Hook (PostToolUse, matcher Bash): after a `git commit` in a session with no request in progress, put ONE line into Claude’s context saying so — at most once per turn. Reads the payload on stdin. Never blocks; always exits 0. Needs componentConfig.thread.sessionBeads; componentConfig.thread.nudge (default true) silences it.',
        (yy) =>
          yy.epilogue(nudgeNarrative(helpTracker())).option('explain', {
            default: false,
            describe: 'Print the decision (speak or silent, and why) to stderr',
            type: 'boolean' as const,
          }),
        async (argv) => {
          const {runThreadNudgeHook} = await import('./nudge');
          process.exit(
            await runThreadNudgeHook({explain: argv.explain === true}),
          );
        },
      )
      .command(
        'guard',
        'Hook (PreToolUse, matcher Bash): the session guard (home-base-mbnjv.5). Refuses, with exit 2 and the reason on stderr, a raw cmux call that is not read-only, a claude call that is not read-only, and thread handoff / spawn / respawn from a subagent (recorded on the parent’s session bead). Points at thread handoff and thread spawn. Reads the payload on stdin. Inert unless componentConfig.thread.handoff.successor is on; install writes its entry only there.',
        (yy) =>
          yy.option('explain', {
            default: false,
            describe: 'Also say "allowed" on stderr when the call is allowed',
            type: 'boolean' as const,
          }),
        async (argv) => {
          const {runThreadGuardHook} = await import('./session-guard');
          process.exit(
            await runThreadGuardHook({explain: argv.explain === true}),
          );
        },
      )
      .command(
        'popup-check',
        'Hook (PreToolUse, matcher AskUserQuestion): a question asked as a pop-up in the session’s own tab, which no inbox shows (home-base-8etk4.4). Reads the payload on stdin. componentConfig.thread.popupCheck.mode in the user or the repo config decides: off (the default) does nothing; permission sends back, with exit 2 and the reason on stderr, a pop-up in which every question only asks permission to merge, push, publish or leave a worktree; inbox also sends back every other pop-up, with the thread ask command that files the same question. The pop-up always opens in plan mode, for a subagent and in a repo without session beads, and in inbox mode, unless it only asks such a permission, when Justin typed in the session in the last 10 minutes. When the check cannot run, the pop-up opens and it exits 1 with one line that says why.',
        (yy) =>
          yy.option('explain', {
            default: false,
            describe: 'Also say on stderr why a pop-up opens',
            type: 'boolean' as const,
          }),
        async (argv) => {
          const {runThreadPopupCheckHook} = await import('./popup-check');
          process.exit(
            await runThreadPopupCheckHook({explain: argv.explain === true}),
          );
        },
      )
      .command(
        'brake',
        'Hook (PreToolUse, every tool): the spend quota brake on a running session (home-base-ys9t7.5 D6). Reads the payload on stdin and the session’s cached quota decision (recomputed every componentConfig.thread.quota.recheckSeconds). Mode observe logs what it would deny to the quota log and allows; mode enforce denies, with exit 2 and the reason on stderr, every call but a short allow-list once the session’s group is over a limit while Justin is away. Inert where componentConfig.thread.quota.mode is off; install writes its entry only where it is not.',
        (yy) => yy,
        async () => {
          const {runThreadBrakeHook} = await import('./quota-brake');
          process.exit(await runThreadBrakeHook());
        },
      )
      .command(
        'full-report',
        'Hook (UserPromptSubmit): answers a prompt of exactly /full-report (home-base-1rxt0.14). Reads the payload on stdin. With componentConfig.thread.fullReportCommand on, it blocks that prompt and shows Justin the output of `thread status --full --session <the payload’s session>` as the reason, so no model turn happens; a report over 10,000 characters is cut at a line and ends with one line saying how to print the rest. Any failure lets the prompt through and says why in a hook message. Off, or any other prompt: prints nothing. Always exit 0. By hand, run `thread status --full` instead.',
        (yy) => yy,
        async () => {
          const {runThreadFullReportHook} = await import('./full-report-hook');
          process.exit(await runThreadFullReportHook());
        },
      )
      .command(
        'request [title..]',
        'File what Justin asked for as a REQUEST bead under this session’s bead, in the session’s own beads DB (or adopt an existing bead with --bead). The first request also names the session. Needs componentConfig.thread.sessionBeads. Exit 0 filed, or with --continues done or nothing to do · 1 refused or failed (with --continues, a step failed, and running it again finishes it) · 2 usage, or with --continues another session already continues that one.',
        (yy) =>
          yy
            .epilogue(requestNarrative(helpTracker()))
            .positional('title', {
              describe:
                'The request in plain words, e.g. "fix the login bug". Several words are joined into one title.',
              type: 'string' as const,
            })
            .option('bead', {
              describe:
                'Adopt this existing bead as the request instead of creating one (looked up in the session’s DB, then the current directory’s)',
              type: 'string' as const,
            })
            .option('continues', {
              describe:
                'Pick up the handoff from that SESSION bead (the handoff block names it): label this session’s bead continues:<id> and that one continued-by:<this>, adopt every open request of that session, carry over its unanswered questions (the open ones, and those archived without an answer, which stay archived and are listed apart), take its title if this session has none yet, and set the workspace name. Safe to run again. With a title or --bead it also files that request.',
              type: 'string' as const,
            })
            .option('done-when', {
              describe:
                'With a title: the new request’s acceptance criteria — what "done" means',
              type: 'string' as const,
            })
            .option('here', {
              default: false,
              describe:
                'File in the CURRENT directory’s beads instead of the session’s (needed when the session’s checkout is gone); that DB is recorded for the session',
              type: 'boolean' as const,
            })
            .option('overarching', {
              default: false,
              describe:
                'Mark this request as the OVERARCHING one: the request whose title describes the whole of the work in this session and the sessions it continues. The session title becomes its title, and every other request of the chain is unmarked. With --bead, marks an existing request (or confirms the current one).',
              type: 'boolean' as const,
            })
            .option('session', {
              describe:
                'Session id to file under (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            })
            .option('short', {
              describe:
                'The request’s short label, 2 to 5 words like a compact commit message, for the cmux workspace description and name: letters, digits, spaces, hyphens and colons. On a new request, or with --bead on an existing one.',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadRequest} = await import('./request');
          const words = (argv.title as string[] | string | undefined) ?? [];
          const title = (Array.isArray(words) ? words : [words]).join(' ');
          process.exit(
            await runThreadRequest({
              bead: argv.bead ?? null,
              continues: argv.continues ?? null,
              doneWhen: argv['done-when'] ?? null,
              here: argv.here === true,
              overarching: argv.overarching === true,
              sessionId: argv.session ?? null,
              short: argv.short ?? null,
              title: title === '' ? null : title,
            }),
          );
        },
      )
      .command(
        'handoff',
        HANDOFF_SUMMARY,
        (yy) =>
          yy
            // The same first line as `justin-sdk --help` (D4), built only
            // when this command is chosen: sdk-identity reads package.json.
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread handoff\n\n${HANDOFF_SUMMARY}`,
            )
            .epilogue(HANDOFF_NARRATIVE)
            .option('note', {
              describe:
                'What the next session must know, one line (appended to the session bead’s notes with a timestamp, and printed in the block)',
              type: 'string' as const,
            })
            .option('to', {
              describe:
                'The successor’s Claude session id; when it already has a session bead the two are linked now (continued-by:/continues:)',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Session id to hand off (default: $CLAUDE_CODE_SESSION_ID). With the successor knob on, only the session this runs in: another id is refused (exit 2).',
              type: 'string' as const,
            })
            .option('model', {
              describe:
                'Knob on only: the successor’s model (`claude --model`, an alias such as opus or a full name). Default: this session’s own model, read from its transcript; when that cannot be read, none is passed (claude’s own default) and the output says why',
              type: 'string' as const,
            })
            .option('effort', {
              describe:
                'Knob on only: the successor’s effort (`claude --effort`): low, medium, high, xhigh or max. Default: this session’s own effort (CLAUDE_EFFORT, else its transcript); when that cannot be read, none is passed and the output says why',
              type: 'string' as const,
            })
            .option('dry-run', {
              default: false,
              describe:
                'Knob on only: print the gate’s answer, the block path, the model and effort, the cmux argument array, the kickoff file and the kickoff; write nothing, open nothing',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadHandoffCommand} = await import('./handoff-successor');
          process.exit(
            await runThreadHandoffCommand({
              dryRun: argv['dry-run'] === true,
              effort: argv.effort ?? null,
              model: argv.model ?? null,
              note: argv.note ?? null,
              sessionId: argv.session ?? null,
              to: argv.to ?? null,
            }),
          );
        },
      )
      .command(
        'compact',
        COMPACT_SUMMARY,
        (yy) =>
          yy
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread compact\n\n${COMPACT_SUMMARY}`,
            )
            .epilogue(COMPACT_NARRATIVE)
            .option('note', {
              describe:
                'Unused since home-base-13h2s.7.9: bare thread compact refuses; pass the note to thread handoff',
              type: 'string' as const,
            })
            .option('done', {
              default: false,
              describe:
                'Run AFTER the compaction: answer the pending question, note "continued by compaction #N (<trigger>)", print the block and the saved note',
              type: 'boolean' as const,
            })
            .option('session', {
              describe: 'Session id (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadCompact} = await import('./compact');
          const {writeStdout} = await import('../write-stdout');
          const result = await runThreadCompact({
            done: argv.done === true,
            note: argv.note ?? null,
            sessionId: argv.session ?? null,
          });
          if (result.stderr !== '') await Bun.write(Bun.stderr, result.stderr);
          if (result.stdout !== '') await writeStdout(result.stdout);
          process.exit(result.exitCode);
        },
      )
      .command(
        'compact-guidance',
        'PreCompact hook (home-base-13h2s.7): print the compaction summary guidance as plain text in a session where componentConfig.thread.handoff.compact is on and its bead can be read; nothing elsewhere. Always exits 0.',
        (yy) =>
          yy.option('hook', {
            default: false,
            describe: 'Read the PreCompact payload from stdin (required)',
            type: 'boolean' as const,
          }),
        async (argv) => {
          // Exit 0 on every path: exit 2 from a PreCompact hook blocks the
          // compaction (D4).
          if (argv.hook !== true) process.exit(0);
          let stdin = '';
          try {
            stdin = readFileSync(0, 'utf8');
          } catch {
            process.exit(0);
          }
          const {runCompactGuidanceHook} = await import('./compact');
          const {writeStdout} = await import('../write-stdout');
          const result = await runCompactGuidanceHook({stdin});
          if (result.stderr !== '') await Bun.write(Bun.stderr, result.stderr);
          if (result.stdout !== '') await writeStdout(result.stdout);
          process.exit(0);
        },
      )
      .command(
        'compact-context',
        'SessionStart hook, matcher compact (home-base-13h2s.7.2): after a compaction, print what session-start adds for a session where componentConfig.thread.handoff.compact is on and its bead can be read, or the trial text in a compaction trial copy (JUSTIN_SDK_COMPACT_TRIAL set); nothing elsewhere. For a settings file that does not run session-start. Writes nothing. Always exits 0.',
        (yy) =>
          yy.option('hook', {
            default: false,
            describe: 'Read the SessionStart payload from stdin (required)',
            type: 'boolean' as const,
          }),
        async (argv) => {
          if (argv.hook !== true) process.exit(0);
          let stdin = '';
          try {
            stdin = readFileSync(0, 'utf8');
          } catch {
            process.exit(0);
          }
          const {runCompactContextHook} = await import('./compact');
          const message = await runCompactContextHook({stdin});
          if (message != null) {
            const {emitHookOutput} = await import('../hook-output');
            emitHookOutput({
              event: message.event,
              forClaude: message.forClaude,
              ...(message.forJustin == null
                ? {}
                : {forJustin: message.forJustin}),
            });
          }
          process.exit(0);
        },
      )
      .command(
        'respawn',
        RESPAWN_RETIRED_SUMMARY,
        (yy) =>
          yy
            // Its old flags (--note, --close-after, …) must reach the
            // handler, which refuses with exit 2, not fail as unknown (1).
            .strict(false)
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread respawn\n\n${RESPAWN_RETIRED_SUMMARY}`,
            ),
        async () => {
          const {RESPAWN_RETIRED_LINES} = await import('./respawn');
          for (const line of RESPAWN_RETIRED_LINES) console.error(line);
          process.exit(2);
        },
      )
      .command(
        'spawn <dir>',
        SPAWN_SUMMARY,
        (yy) =>
          yy
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread spawn <dir>\n\n${SPAWN_SUMMARY}`,
            )
            .epilogue(SPAWN_NARRATIVE)
            .positional('dir', {
              describe:
                'The directory the new session starts in (~ is allowed)',
              type: 'string' as const,
            })
            .option('name', {
              describe:
                'The title after the tag and any marks, which also names the Claude Code session (default: "new session <directory name>")',
              type: 'string' as const,
            })
            .option('remote-control', {
              default: false,
              describe:
                'Start claude with Remote Control, named after the workspace, so the Claude app can open it',
              type: 'boolean' as const,
            })
            .option('continues', {
              describe:
                'The session bead this new session continues. Typed as JUSTIN_SDK_CONTINUES before claude, so where componentConfig.thread.handoff.autoPickup is on the new session picks up that session’s open requests and questions by itself',
              type: 'string' as const,
            })
            .option('anyway', {
              default: false,
              describe:
                'Start even when the already-held check (componentConfig.thread.spawn.holdersGate, default off) finds a bead in the kickoff held by another unfinished session. Only on Justin’s go.',
              type: 'boolean' as const,
            })
            .option('model', {
              describe:
                'The new session’s model (`claude --model`); default: claude’s own default. A spawn starts new work, so it does not take this session’s model; thread handoff does',
              type: 'string' as const,
            })
            .option('effort', {
              describe:
                'The new session’s effort (`claude --effort`): low, medium, high, xhigh or max; default: claude’s own default',
              type: 'string' as const,
            })
            .option('kickoff', {
              describe:
                'The first prompt: written to a kickoff file and handed to claude, so the new session starts on it with no keystroke. Mutually exclusive with --kickoff-file.',
              type: 'string' as const,
            })
            .option('kickoff-file', {
              describe:
                'Read the first prompt from this file (for a long or multi-line kickoff). Mutually exclusive with --kickoff.',
              type: 'string' as const,
            })
            .conflicts('kickoff', 'kickoff-file')
            .option('dry-run', {
              default: false,
              describe:
                'Print the workspace name, directory and command; do not touch cmux',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadSpawn} = await import('./spawn');
          let kickoff: string | null = argv.kickoff ?? null;
          const kickoffFile = argv['kickoff-file'] ?? null;
          if (kickoffFile != null) {
            try {
              kickoff = readFileSync(kickoffFile, 'utf8');
            } catch (error) {
              console.error(
                `thread spawn: refused: --kickoff-file ${kickoffFile} cannot be read: ${String(error)}`,
              );
              process.exit(2);
            }
          }
          process.exit(
            await runThreadSpawn({
              anyway: argv.anyway === true,
              dir: argv.dir ?? null,
              dryRun: argv['dry-run'] === true,
              effort: argv.effort ?? null,
              kickoff,
              model: argv.model ?? null,
              name: argv.name ?? null,
              remoteControl: argv['remote-control'] === true,
              ...(argv.continues != null ? {continues: argv.continues} : {}),
            }),
          );
        },
      )
      .command(
        'open',
        OPEN_SUMMARY,
        (yy) =>
          yy
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread open\n\n${OPEN_SUMMARY}`,
            )
            .epilogue(OPEN_NARRATIVE)
            .option('since', {
              describe:
                'Only sessions with activity in this window: a number and h, d or w (24h, 3d, 2w). Default: componentConfig.thread.openSince, else 7d',
              type: 'string' as const,
            })
            .option('days', {
              describe: 'The same as --since <N>d (kept as an alias)',
              type: 'number' as const,
            })
            .option('limit', {
              describe:
                'Open at most N sessions, the first N in the reopen order (starred, waiting on you, to land or an open question, cut off mid-turn, then newest; see ORDER); the rest are listed under "Not opened: over the limit"',
              type: 'number' as const,
            })
            .option('repo', {
              describe:
                'Only sessions in this repo: its folder name or its project tag, any case (repeat the flag, or comma-separate, for several)',
              string: true,
              type: 'array' as const,
            })
            .option('per-project', {
              default: false,
              describe:
                'One new cmux window per project instead of one window for all',
              type: 'boolean' as const,
            })
            .option('include', {
              describe:
                'Also reopen these sections: answered, handedOff, doneQuestions (comma-separated, or repeat the flag)',
              string: true,
              type: 'array' as const,
            })
            .option('color', {
              default: true,
              describe:
                'Colour each workspace this run opens with its project colour (~/.config/cmux-arrange/colors.json overrides, then assigned, then the built-in project colours); moved workspaces keep theirs; --no-color skips it',
              type: 'boolean' as const,
            })
            .option('include-open', {
              default: false,
              describe:
                'Also show sessions already open in another cmux window: their workspaces are MOVED into the new window (never resumed a second time); --undo moves them back',
              type: 'boolean' as const,
            })
            .option('restore', {
              default: true,
              describe:
                'Type the unsent text stored for each session it opens back into the new input box, on one line, never sent (see RESTORED DRAFTS); --no-restore skips it',
              type: 'boolean' as const,
            })
            .option('restore-failed', {
              default: false,
              describe:
                'Instead: open every session whose old tab came back after the last restart without its Claude (states "restore failed" and "shell in tab") as a new tab of its old workspace, newest first, leaving the old tab alone (see RESTORE FAILED)',
              type: 'boolean' as const,
            })
            .option('include-untracked', {
              default: false,
              describe:
                'Also reopen sessions with no session bead. Not built yet: refuses.',
              type: 'boolean' as const,
            })
            .option('force-unplaced', {
              default: false,
              describe:
                'Open even when a live Claude pane does not show which session it holds (see CANNOT TELL)',
              type: 'boolean' as const,
            })
            .option('dry-run', {
              default: false,
              describe: 'Print what would open; open nothing, write nothing',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe:
                'Print the record (the plan and what was opened) as JSON',
              type: 'boolean' as const,
            })
            .option('undo', {
              default: false,
              describe:
                'Close what the latest run opened, keeping any workspace with unsent text, Claude working, or use since the run (see UNDO)',
              type: 'boolean' as const,
            })
            .option('close-tabs', {
              default: false,
              describe:
                'With --undo, default off: also close each tab a --restore-failed run opened in an old workspace, one at a time, with thread close --tab checks; without it they are named for you to close by hand (see UNDO)',
              type: 'boolean' as const,
            })
            .option('list', {
              default: false,
              describe:
                'List the recorded runs, newest first: when, the filters, how many opened and moved, whether undone, and the --undo --run command for each (reads the records only)',
              type: 'boolean' as const,
            })
            .option('run', {
              describe:
                'With --undo: the run to undo, by its record file name under opens/ (e.g. 2026-10-18T12-34-56.789Z)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadOpen} = await import('./open');
          const at = process.argv.indexOf('open');
          process.exit(
            await runThreadOpen({
              argv: at === -1 ? [] : process.argv.slice(at + 1),
              closeTabs: argv['close-tabs'] === true,
              color: argv.color !== false,
              days: argv.days ?? null,
              dryRun: argv['dry-run'] === true,
              forceUnplaced: argv['force-unplaced'] === true,
              include: (argv.include ?? []).map(String),
              includeOpen: argv['include-open'] === true,
              includeUntracked: argv['include-untracked'] === true,
              json: argv.json === true,
              limit: argv.limit ?? null,
              list: argv.list === true,
              perProject: argv['per-project'] === true,
              // G6: absent stays absent, so a bare or blank --repo can refuse.
              repos: argv.repo?.map(String),
              restore: argv.restore !== false,
              restoreFailed: argv['restore-failed'] === true,
              run: argv.run ?? null,
              since: argv.since ?? null,
              undo: argv.undo === true,
            }),
          );
        },
      )
      .command(
        'close [workspaces..]',
        CLOSE_SUMMARY,
        (yy) =>
          yy
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread close <workspace…> [--session <id>…] [--dry-run] [--json]\n$0 thread close --tab (--session <id>… | --handed-off) [--dry-run] [--json]\n$0 thread close --all-except [--keep <workspace|session|bead>…] [--keep-active <duration>] [--close-shared-tty] [--dry-run | --apply] [--json]\n\n${CLOSE_SUMMARY}`,
            )
            .epilogue(CLOSE_NARRATIVE)
            .positional('workspaces', {
              describe:
                'Workspaces to close: uuids (cmux tree --id-format both) or workspace:N refs',
              string: true,
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Close the workspace that holds this Claude session (repeat for several); refused when no live process holds it or it shows in more than one workspace',
              string: true,
              type: 'array' as const,
            })
            .option('tab', {
              default: false,
              describe:
                'Close only the tab (cmux surface) holding each --session or --handed-off session, with close-surface; its workspace and other tabs stay open and are not signalled. The only tab in its workspace closes the workspace (see TABS). Takes no workspaces',
              type: 'boolean' as const,
            })
            .option('handed-off', {
              default: false,
              describe:
                'Add every live session whose own session bead (in any repo, read through the sessions index) has the handed-off label and a continued-by: label, as if each were named with --session; the selection and every live session not selected are printed. A handed-off session no successor picked up is not selected',
              type: 'boolean' as const,
            })
            .option('all-except', {
              default: false,
              describe:
                'Close every workspace in every cmux window except the kept ones (see ALL EXCEPT). A dry run unless --apply is given',
              type: 'boolean' as const,
            })
            .option('keep', {
              describe:
                '--all-except only: also keep this workspace (uuid or workspace:N), or the workspace of this session id or session bead id (repeat for several); a value that matches nothing refuses the run',
              string: true,
              type: 'array' as const,
            })
            .option('keep-active', {
              describe:
                '--all-except only: keep a session active within this long (30m, 24h, 2d, or 0). Default 24h',
              type: 'string' as const,
            })
            .option('close-shared-tty', {
              default: false,
              describe:
                '--all-except only: let a tab whose terminal another tab also reports close, when a login or an idle shell runs on that terminal and nothing else does, its own screen shows an idle shell prompt (not a blank screen) and every live Claude process was placed (see ALL EXCEPT). Off by default',
              type: 'boolean' as const,
            })
            .option('apply', {
              default: false,
              describe:
                '--all-except only: close for real. Runs thread tabs record first and closes nothing if it fails',
              type: 'boolean' as const,
            })
            .option('dry-run', {
              default: false,
              describe:
                'Run every check and print what would close and what would be kept; signal, close and write nothing (--all-except does this by default)',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print what was found and done as JSON',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadClose} = await import('./close');
          const given = argv.workspaces as string[] | string | undefined;
          process.exit(
            await runThreadClose({
              allExcept: argv['all-except'] === true,
              apply: argv.apply === true,
              closeSharedTty: argv['close-shared-tty'] === true,
              dryRun: argv['dry-run'] === true,
              handedOff: argv['handed-off'] === true,
              json: argv.json === true,
              keep: (argv.keep ?? []).map(String),
              keepActive:
                argv['keep-active'] == null
                  ? null
                  : String(argv['keep-active']),
              sessions: (argv.session ?? []).map(String),
              tab: argv.tab === true,
              workspaces: (Array.isArray(given)
                ? given
                : given == null
                  ? []
                  : [given]
              ).map(String),
            }),
          );
        },
      )
      .command(
        'title <title..>',
        'Rename this session’s bead (and drop its auto-title label). Overrides the name the first request gave it. Needs componentConfig.thread.sessionBeads.',
        (yy) =>
          yy
            .positional('title', {
              describe: 'The new session title. Several words are one title.',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Session id to rename (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadTitle} = await import('./request');
          const words = (argv.title as string[] | string | undefined) ?? [];
          process.exit(
            await runThreadTitle({
              sessionId: argv.session ?? null,
              title: (Array.isArray(words) ? words : [words]).join(' '),
            }),
          );
        },
      )
      .command(
        'mark',
        'Mark this session as a mayor session (--mayor): label its bead session-role:mayor and run the workspace name follow-up, so cmux shows [MAYOR] at once. Or as a conductor session (--conductor): label it session-role:conductor, which a link passes on to the next session; no name changes, and the handoff block does not read it. A session never carries both roles, and the mayor wins: --conductor on a mayor session writes nothing and says so, and --mayor removes session-role:conductor. Safe to run again: a bead that has the label gets no write. It always acts on the session it runs in. Exit 0 the mark holds, or --hook and a subagent · 1 not marked, including no session bead yet (a bead is filed in the background after the first prompt), so run it again in a moment · 2 no mark named. --conductor --hook prints nothing and exits 0 on every path, for the conductor skill’s Stop hook.',
        (yy) =>
          yy
            .option('mayor', {
              default: false,
              describe: 'The mark: this session is a mayor session',
              type: 'boolean' as const,
            })
            .option('conductor', {
              default: false,
              describe:
                'The mark: this session is a conductor session (session-role:conductor). With --mayor too, the mayor wins',
              type: 'boolean' as const,
            })
            .option('hook', {
              default: false,
              describe:
                'Read the hook payload from stdin. A payload with agent_id came from a subagent: nothing happens, because a subagent loading the skill must not mark its parent. The session is the payload’s session_id',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadMark} = await import('./mark-mayor');
          process.exit(
            await runThreadMark({
              conductor: argv.conductor === true,
              hook: argv.hook === true,
              mayor: argv.mayor === true,
            }),
          );
        },
      )
      .command(
        'star <ref>',
        'Star a session: shorthand for `thread flag <ref> --add ⭐` (home-base-kwand.5). <ref> is a session bead id, a claude session id (or its first 8 or more characters), or a chain name; a session that handed off stars its chain’s newest session. Works from any repo for a session bead in another repo’s database. Prints "Undo: thread unmark --mark <id>". Exit 0 starred, or already starred · 1 not written (why is printed) · 2 usage.',
        (yy) =>
          yy.positional('ref', {
            describe:
              'The session: its session bead id, its claude session id or first 8+ characters, or its chain name',
            type: 'string' as const,
          }),
        async (argv) => {
          const {runThreadFlag, STAR} = await import('./session-flags');
          process.exit(
            runThreadFlag('thread star', {
              emoji: STAR,
              op: 'add',
              ref: argv.ref ?? null,
            }),
          );
        },
      )
      .command(
        'unstar <ref>',
        'Unstar a session: shorthand for `thread flag <ref> --remove ⭐` (home-base-kwand.5). The star is removed from EVERY session of the chain, so the chain shows none. <ref> as for `thread star`. Prints "Undo: thread unmark --mark <id>". Exit 0 unstarred, or not starred · 1 not written (why is printed) · 2 usage.',
        (yy) =>
          yy.positional('ref', {
            describe:
              'The session: its session bead id, its claude session id or first 8+ characters, or its chain name',
            type: 'string' as const,
          }),
        async (argv) => {
          const {runThreadFlag, STAR} = await import('./session-flags');
          process.exit(
            runThreadFlag('thread unstar', {
              emoji: STAR,
              op: 'remove',
              ref: argv.ref ?? null,
            }),
          );
        },
      )
      .command(
        'flag <ref>',
        'Justin’s flags on a session: a set of emoji, ⭐ by default (home-base-kwand.5, epic home-base-kwand D4). Each flag is a label `mark:<code points>` on the session bead: the emoji’s code points in lowercase hex joined by -, with U+FE0F and U+FE0E dropped, so ⭐ and ⭐️ are one flag (`mark:2b50`). A chain shows the union of its sessions’ flags: --add puts the flag on the chain’s newest session, --remove takes it off every session of the chain. A chain that cannot be read whole is refused, nothing written. Not the same as `thread mark --mayor`. Each change is recorded in marks-undo.jsonl first; `thread unmark --mark <id>` reverses it. Exit 0 written, or nothing to change · 1 not written · 2 usage.',
        (yy) =>
          yy
            .positional('ref', {
              describe:
                'The session: its session bead id, its claude session id or first 8+ characters, or its chain name',
              type: 'string' as const,
            })
            .option('add', {
              describe: 'The emoji to add',
              type: 'string' as const,
            })
            .option('remove', {
              describe: 'The emoji to remove',
              type: 'string' as const,
            })
            .conflicts('add', 'remove'),
        async (argv) => {
          const {runThreadFlag} = await import('./session-flags');
          const emoji = argv.add ?? argv.remove ?? null;
          if (emoji == null) {
            console.error(
              'thread flag: name the change: --add <emoji> or --remove <emoji>. Nothing was written.',
            );
            process.exit(2);
          }
          process.exit(
            runThreadFlag('thread flag', {
              emoji,
              op: argv.add == null ? 'remove' : 'add',
              ref: argv.ref ?? null,
            }),
          );
        },
      )
      .command(
        'label <op> <question> <label>',
        'Add or remove one of Justin’s labels on a QUESTION bead, at its source in any repo (home-base-qzftf.4). <question> is its Q id or bead id, found as `thread answer --relay` finds it. <label> is one emoji, stored as `mark:<code points>` like a session’s flags (📋 and 📋️ are one label, mark:1f4cb), or one line of text, stored as `tag:<text>` with every character outside A-Z, a-z, 0-9 and - written as _<hex code point>_ (later is tag:later, spring planting is tag:spring_20_planting) (home-base-qzftf.9). A label whose stored form is longer than br’s 50 characters is refused (exit 2). A label already there, or already absent, writes nothing and says so. --dry-run does every read and writes nothing; --json prints one object: written, refused, reason, database, repo, questionBead, shownId, title, label, labels. Exit 0 written, nothing to change, or a clean dry run · 1 refused or not written · 2 usage.',
        (yy) =>
          yy
            .positional('op', {
              choices: ['add', 'remove'] as const,
              demandOption: true,
            })
            .positional('question', {
              demandOption: true,
              type: 'string' as const,
            })
            .positional('label', {demandOption: true, type: 'string' as const})
            .option('dry-run', {
              default: false,
              describe: 'Check everything, write nothing',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print one JSON object',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadLabel} = await import('./question-label');
          process.exit(
            await runThreadLabel({
              dryRun: argv.dryRun,
              env: process.env,
              json: argv.json,
              label: argv.label,
              op: argv.op,
              question: argv.question,
            }),
          );
        },
      )
      .command(
        'item <op> <id>',
        'Archive a question or a record at its source, or unarchive it (home-base-qzftf.4, home-base-qzftf.6.4). A record is an FYI or an answer that `thread fyi` or `thread reply` filed. archive closes it with the close reason `archived: by <--by>; no answer was given` and adds the label `archived`: for a question, no answer is given, its session must not do what it asked, nothing restarts it, and no default is taken. One already closed is refused, naming how. A P0, a P1 or a risky-default question needs --confirm-blocking; a record never does. unarchive reopens a question or a record closed as archived and removes the label; one closed any other way (an answered question) is refused and stays closed. For a question, unarchive first adds the sid: label of the newest session of its chain when the question lacks it (home-base-qzftf.10), so that session lists it again; when that session cannot be found it still reopens the question and says, in its output and in reason, that it may not be listed. <id> is a question’s Q id or bead id, or a record’s bead id; any other bead is refused. --dry-run writes nothing; --json prints one object: written, refused, reason, database, repo, questionBead (a record’s bead id too), shownId (null for a record), title, closeReason, labels. Exit 0 written or a clean dry run · 1 refused or not written · 2 usage.',
        (yy) =>
          yy
            .positional('op', {
              choices: ['archive', 'unarchive'] as const,
              demandOption: true,
            })
            .positional('id', {
              demandOption: true,
              describe:
                'A question’s Q id or bead id, or a record’s (an FYI or an answer) bead id',
              type: 'string' as const,
            })
            .option('by', {
              default: 'Justin',
              describe: 'Who archived, for the close reason',
              type: 'string' as const,
            })
            .option('confirm-blocking', {
              default: false,
              describe: 'Archive a P0, P1 or risky-default question anyway',
              type: 'boolean' as const,
            })
            .option('dry-run', {
              default: false,
              describe: 'Check everything, write nothing',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print one JSON object',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadItem} = await import('./item-archive');
          process.exit(
            await runThreadItem({
              by: argv.by,
              confirmBlocking: argv.confirmBlocking,
              dryRun: argv.dryRun,
              env: process.env,
              id: argv.id,
              json: argv.json,
              op: argv.op,
            }),
          );
        },
      )
      .command(
        'default-used <id>',
        DEFAULT_USED_SUMMARY,
        (yy) =>
          yy
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread default-used <Q id or bead id> [--dry-run] [--json] [--session <id>]\n\n${DEFAULT_USED_SUMMARY}`,
            )
            .positional('id', {
              demandOption: true,
              describe: 'The question: its Q id or bead id',
              type: 'string' as const,
            })
            .option('dry-run', {
              default: false,
              describe: 'Check everything, write nothing',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print one JSON object',
              type: 'boolean' as const,
            })
            .option('session', {
              describe:
                'The session that goes ahead (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadDefaultUsed} = await import('./default-used');
          process.exit(
            await runThreadDefaultUsed({
              dryRun: argv.dryRun,
              env: process.env,
              id: argv.id,
              json: argv.json,
              sessionId: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'continue-request',
        CONTINUE_REQUEST_SUMMARY,
        (yy) =>
          yy
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread continue-request --session <session id> --answered <Q id or bead id>… [--dry-run] [--json]\n\n${CONTINUE_REQUEST_SUMMARY}\n\n${CONTINUE_REQUEST_DETAILS}`,
            )
            .option('session', {
              describe:
                'The session to continue: its Claude Code session id. Required; never taken from the environment',
              type: 'string' as const,
            })
            .option('answered', {
              array: true,
              describe:
                'The questions he just answered, by Q id or bead id; each must be a question of that session closed as answered',
              type: 'string' as const,
            })
            .option('dry-run', {
              default: false,
              describe: 'Check everything and print the request, write nothing',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe:
                'Print one JSON object: {version, outcome, reason, path, text, request, blocking}',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runContinueRequest} = await import('./continue-request');
          process.exit(
            await runContinueRequest({
              answered: (argv.answered ?? []).map(String),
              cwd: process.cwd(),
              dryRun: argv.dryRun,
              env: process.env,
              json: argv.json,
              now: new Date(),
              sessionId: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'defaults-used',
        DEFAULTS_USED_SUMMARY,
        (yy) =>
          yy
            .usage(
              `${helpHeader('justin-sdk', dirname(import.meta.dirname))}\n\n$0 thread defaults-used [--chain <name|bead|session>] [--request <id>] [--json]\n\n${DEFAULTS_USED_SUMMARY}`,
            )
            .option('chain', {
              describe:
                'Only the questions of this handoff chain: its name, a session bead or a session id',
              type: 'string' as const,
            })
            .option('request', {
              describe: 'Only the questions filed for this request bead',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print one JSON object: entries, problems',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadDefaultsUsed} = await import('./defaults-used');
          process.exit(
            await runThreadDefaultsUsed({
              chain: argv.chain ?? null,
              env: process.env,
              json: argv.json,
              request: argv.request ?? null,
            }),
          );
        },
      )
      .command(
        'workspace-name',
        'Name this session’s cmux workspace "[REPO] <session title>", keeping a name Justin set in parentheses (home-base-j8q3e.5). Every name it sets is written first to workspace-names.jsonl under the threads state dir. Needs componentConfig.thread.nameWorkspaces, except --dry-run. Exit 0 done or nothing to do · 1 not set (the reason is printed) · 2 usage.',
        (yy) =>
          yy
            .option('all', {
              default: false,
              describe:
                'With --dry-run: the preview over EVERY open cmux workspace (its name now, what it would become, the rule, the session that would name it). Read-only. Refused without --dry-run.',
              type: 'boolean' as const,
            })
            .option('description', {
              default: false,
              describe:
                'Only the workspace DESCRIPTION, the name left as it is (home-base-jm5kg.18): write what the capture hook writes, read it back and print it. Needs componentConfig.thread.workspaceDescription, except with --dry-run.',
              type: 'boolean' as const,
            })
            .option('dry-run', {
              default: false,
              describe:
                'Print the name it would set and which rule decided; read cmux, write nothing. Works with the knob off.',
              type: 'boolean' as const,
            })
            .option('restore', {
              default: false,
              describe:
                'Put back every name the tool replaced, for each recorded workspace whose name is still the tool’s; one renamed since is left alone and listed. With --dry-run it lists what it would do.',
              type: 'boolean' as const,
            })
            .option('session', {
              describe:
                'Session id or session bead id (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            })
            .option('workspace', {
              describe:
                'Workspace uuid to name (or, with --restore, the only one to restore) instead of the one holding the session’s surface. Never defaults to the caller’s.',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadWorkspaceName} = await import(
            './workspace-name-session'
          );
          process.exit(
            await runThreadWorkspaceName({
              all: argv.all,
              description: argv.description,
              dryRun: argv['dry-run'],
              restore: argv.restore,
              session: argv.session ?? null,
              workspace: argv.workspace ?? null,
            }),
          );
        },
      )
      .command(
        'ask <question..>',
        'File a question for Justin as a bead (type question, labels ask + sid:<id>) under this session’s bead, the moment you need it — it does not block. --to links it to a request; --about names another session it is about. P0 = the session stops without it (no --default); P1–P3 need --default; P4 = FYI. Needs componentConfig.thread.sessionBeads. Exit 0 filed · 1 no session/br failed · 2 the ask is invalid.',
        (yy) =>
          yy
            // home-base-5igc3.127.3: yargs reads `--no-change '<why>'` as
            // `--change` false and the reason as one more word of the question
            // (measured on yargs 18.0.0). `thread ask` has no `--no-` form.
            .parserConfiguration({'boolean-negation': false})
            .epilogue(ASK_NARRATIVE)
            .positional('question', {
              describe:
                'The question, one line, at most 200 characters. Several words are one question.',
              type: 'string' as const,
            })
            .option('priority', {
              alias: 'p',
              describe:
                'REQUIRED. 0 = I cannot go on without it · 1–3 = I go on with my --default · 4 = FYI',
              type: 'string' as const,
            })
            .option('header', {
              describe: 'A short tag, at most 12 characters (e.g. "Export DB")',
              type: 'string' as const,
            })
            .option('context', {
              describe:
                'One bullet of context Justin needs to answer without remembering the session. Repeat for more.',
              type: 'string' as const,
            })
            .option('change', {
              describe:
                'A change the question asks about: <repo path>:<what>, or <what> alone for the repo of the current directory. <what> is a branch (compared with the default branch, from where they split), a commit, A..B or A...B. Checked now and stored as two commit ids, so he sees what he was asked about even when the branch moves. Repeat for more.',
              type: 'string' as const,
            })
            .option('pr', {
              describe:
                'The pull request that holds the --change: https://github.com/<owner>/<repo>/pull/<n>. Without it, the open pull request of a --change branch is looked up with gh (5 seconds). Nothing is pushed and no pull request is opened. Give it once.',
              type: 'string' as const,
            })
            .option('document', {
              describe:
                'A file he must read, copied to ~/.local/share/justin-threads/documents/<question bead id>/, so he can still open it after the original is gone. Repeat for more. That folder is outside the Claude Code sandbox.',
              type: 'string' as const,
            })
            .option('option', {
              describe:
                'A choice, "<Label>: <why>" (split on the first ": "). None, or two or more. Repeat for each.',
              type: 'string' as const,
            })
            .option('recommend', {
              describe: 'The letter of the option you recommend (a, b, …)',
              type: 'string' as const,
            })
            .option('default', {
              describe:
                'What you will do if Justin never answers. Required for P1–P3, refused for P0.',
              type: 'string' as const,
            })
            .option('to', {
              describe:
                'The request this question is for (default: the session’s only in-progress request). A to: label, not the parent — the parent is always the session bead. Looked up in the session’s DB, then the current directory’s.',
              type: 'string' as const,
            })
            .option('about', {
              describe:
                'The other session this question is about, such as "restart session X?": a claude session id, a session bead id or a chain name. Checked when the question is filed, from the sessions index and the chain-name registry (no br read); one that names no known session is refused (exit 2) and nothing is filed. Recorded as the label about-session:<session bead id>; the report then prints About the session: and Its tab:, the thread focus command for that session’s tab. Give it once.',
              type: 'string' as const,
            })
            .option('anyway', {
              describe:
                'Why this question must be asked although it asks permission to merge, push, publish or leave a worktree, or only asks Justin to try finished work. Files a P0 the permission check or the try check would refuse, with the reason as its first context line and the label asked-anyway. It changes nothing where the check is off (the default) or would not refuse the question. Give it once.',
              type: 'string' as const,
            })
            .option('no-change', {
              describe:
                'Why a question that asks Justin to approve a change has none to show him: files it where the change check would send it back. The reason becomes the last context line, "No change to show: <why>", on every question it is given on. Not with --change or --document. Give it once.',
              type: 'string' as const,
            })
            .option('do', {
              default: false,
              describe:
                'Something Justin has to DO (test on a device, run a command)',
              type: 'boolean' as const,
            })
            .option('approve', {
              default: false,
              describe: 'A yes/no approval',
              type: 'boolean' as const,
            })
            .option('risky-default', {
              default: false,
              describe:
                'The --default deletes, publishes, spends, touches a real account, or cannot be undone cheaply: labels the question risky-default, so no tool restarts the session on that default. Refused on a P0, which has no default.',
              type: 'boolean' as const,
            })
            .option('default-waits', {
              default: false,
              describe:
                'The --default builds, changes or runs nothing until Justin answers ("nothing moves until you answer", "it stays off until you turn it on", "I do not run it"): labels the question default-waits, so its default is never "used": thread default-used refuses it and What to mark never names it, and it stays in his inbox. Refused on a P0, a P4 and --do.',
              type: 'boolean' as const,
            })
            .option('run', {
              describe:
                'EXPERIMENTAL AND OFF: refused (exit 2) unless componentConfig.thread.runApproved.enabled is true in the user config. Not an approval path. With --approve, the one command, recorded as a Run: line. One line, at most 500 characters, no single quote, backslash or backtick.',
              type: 'string' as const,
            })
            .option('timeout', {
              describe:
                'How long a P2 or P3 question waits for Justin before a restart of this session may act on its --default: <N>h or <N>d, 1h to 90d. Without it the timer is 24 hours. A P1 has no timer: its session is not restarted until he answers. Refused on a P0, a P1, a P4, --do and --risky-default.',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Session id to file under (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadAsk} = await import('./ask');
          const {flagText, repeatedFlags} = await import('./flag-values');
          const flags = argv as Record<string, unknown>;
          const runFlag: unknown = argv.run;
          const timeoutFlag: unknown = argv.timeout;
          process.exit(
            await runThreadAsk({
              about: flagText(flags.about),
              anyway: flagText(flags.anyway),
              approve: argv.approve === true,
              changes: repeated(flags.change),
              context: repeated(argv.context),
              default: flagText(flags.default),
              defaultWaits: argv['default-waits'] === true,
              do: argv.do === true,
              documents: repeated(flags.document),
              header: flagText(flags.header),
              noChange: flagText(flags['no-change']),
              options: repeated(argv.option),
              pr: flagText(flags.pr),
              priority: flagText(flags.priority),
              question: positionalWords(argv.question).join(' '),
              recommend: flagText(flags.recommend),
              // home-base-qx61b.2.3 F8: --run and --timeout keep their own
              // refusals below; every other one-value flag is checked here.
              repeatedFlags: repeatedFlags(flags, [
                'priority',
                'header',
                'recommend',
                'default',
                'to',
                // home-base-zoaly D7: one question is about one session.
                'about',
                'session',
                // home-base-8etk4.1: one question has one reason.
                'anyway',
                // home-base-5igc3.127.1: the one pull request of the change.
                'pr',
                // home-base-5igc3.127.3: one question has one reason.
                'no-change',
              ]),
              riskyDefault: argv['risky-default'] === true,
              run: typeof runFlag === 'string' ? runFlag : null,
              runRepeated: Array.isArray(runFlag),
              sessionId: flagText(flags.session),
              timeout: typeof timeoutFlag === 'string' ? timeoutFlag : null,
              timeoutRepeated: Array.isArray(timeoutFlag),
              to: flagText(flags.to),
            }),
          );
        },
      )
      // home-base-qx61b.2 R1 to R3: light records for Justin's triage inbox.
      .command(
        // `[text..]`, not `<text..>`: a missing text reaches validateRecord and
        // exits 2 with one line, where yargs would print the help and exit 1.
        'fyi [text..]',
        'File one thing Justin should know as a light record, as well as writing it in your message: a bead of type docs, labels fyi + sid:<id>, with NO parent, open until Justin archives it. It never blocks and has no default. --to links it to a request (default: the session’s only in-progress request); --no-to links none. Needs componentConfig.thread.sessionBeads. Exit 0 filed · 1 no session, br failed, unknown --to or --context-file unreadable · 2 no text, an empty --context-file, a flag given twice, or two flags that conflict.',
        (yy) =>
          yy
            .positional('text', {
              describe:
                'What he should know, one line. Several words are one line.',
              type: 'string' as const,
            })
            .option('context', {
              describe:
                'A line of detail, free text. Optional; repeat for more. Not with --context-file.',
              type: 'string' as const,
            })
            .option('context-file', {
              describe:
                'Read the detail from this file instead, kept as written: for long or multi-line detail. Not with --context. Unreadable: exit 1, nothing filed; empty: exit 2.',
              type: 'string' as const,
            })
            .option('to', {
              describe:
                'The request it is about (default: the session’s only in-progress request). A to: label, never a parent. Looked up in the session’s DB, then the current directory’s. --no-to: no to: label at all; not with --to.',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Session id to file for (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {recordToFlag, runThreadRecord} = await import('./records');
          const {flagText, repeatedFlags} = await import('./flag-values');
          const flags = argv as Record<string, unknown>;
          const to = recordToFlag(flags.to);
          process.exit(
            await runThreadRecord({
              answer: null,
              context: repeated(argv.context),
              contextFile: flagText(flags['context-file']),
              kind: 'fyi',
              noTo: to.noTo,
              repeated: [
                ...(to.repeated ? ['to'] : []),
                ...repeatedFlags(flags, ['context-file', 'session']),
              ],
              sessionId: flagText(flags.session),
              text: positionalWords(argv.text).join(' '),
              to: to.to,
            }),
          );
        },
      )
      .command(
        'reply [question..]',
        'File your answer to a question Justin asked as a light record, as well as writing it in your message: a bead of type docs, labels reply + sid:<id>, with NO parent, titled with his question, the answer as free text. Open until Justin archives it; it never blocks. --to links it to a request (default: the session’s only in-progress request); --no-to links none. Needs componentConfig.thread.sessionBeads. Exit 0 filed · 1 no session, br failed, unknown --to or --answer-file unreadable · 2 no question, no answer, an empty --answer-file, a flag given twice, or two flags that conflict.',
        (yy) =>
          yy
            .positional('question', {
              describe:
                'His question, in his words, one line. Several words are one question.',
              type: 'string' as const,
            })
            .option('answer', {
              describe:
                'Your answer, free text, no required parts. This or --answer-file is required.',
              type: 'string' as const,
            })
            .option('answer-file', {
              describe:
                'Read the answer from this file instead, kept as written: for a long or multi-line answer. Not with --answer. Unreadable: exit 1, nothing filed; empty: exit 2.',
              type: 'string' as const,
            })
            .option('to', {
              describe:
                'The request it is about (default: the session’s only in-progress request). A to: label, never a parent. Looked up in the session’s DB, then the current directory’s. --no-to: no to: label at all; not with --to.',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Session id to file for (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {recordToFlag, runThreadRecord} = await import('./records');
          const {flagText, repeatedFlags} = await import('./flag-values');
          const flags = argv as Record<string, unknown>;
          const to = recordToFlag(flags.to);
          process.exit(
            await runThreadRecord({
              answer: flagText(flags.answer),
              answerFile: flagText(flags['answer-file']),
              context: [],
              kind: 'reply',
              noTo: to.noTo,
              repeated: [
                ...(to.repeated ? ['to'] : []),
                ...repeatedFlags(flags, ['answer', 'answer-file', 'session']),
              ],
              sessionId: flagText(flags.session),
              text: positionalWords(argv.question).join(' '),
              to: to.to,
            }),
          );
        },
      )
      .command(
        'run-approved',
        RUN_APPROVED_SUMMARY,
        (yy) =>
          yy
            .epilogue(RUN_APPROVED_NARRATIVE)
            .option('ask', {
              describe:
                'The question Justin approved: its id (Q255) or its bead id',
              type: 'string' as const,
            })
            .option('run', {
              describe:
                "The exact command, in single quotes, byte for byte the question's Run: line",
              type: 'string' as const,
            })
            .option('dry-run', {
              default: false,
              describe:
                'Do checks 1 to 4 and print each proof; write nothing, run nothing',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {dryRunFormProblem, runApproved, runApprovedUsage} =
            await import('./run-approved');
          const {approvalTranscriptsRoot} = await import(
            './run-approved-proof'
          );
          // vy95a.17.3 F7: read the raw arguments, before trusting yargs.
          const form = dryRunFormProblem(process.argv.slice(2));
          if (form != null) {
            console.error(`thread run-approved: ${form}. Nothing was run.`);
            process.exit(2);
          }
          const usage = runApprovedUsage({
            ask: argv.ask,
            run: argv.run,
            session: (argv as Record<string, unknown>).session,
          });
          if (usage != null) {
            console.error(`thread run-approved: ${usage}`);
            process.exit(2);
          }
          // D1: the proofs are read under the one real root, never one an
          // env variable or a flag names.
          const root = approvalTranscriptsRoot();
          if (root.kind === 'unknown') {
            console.error(
              `thread run-approved: refused: the home directory could not be read from the password database: ${root.reason}. Nothing was run.`,
            );
            process.exit(3);
          }
          const result = runApproved({
            ask: String(argv.ask),
            dryRun: argv['dry-run'] === true,
            root: root.root,
            run: String(argv.run),
          });
          for (const line of result.stderr) console.error(line);
          process.exit(result.exitCode);
        },
      )
      .command(
        'answers',
        'What Justin answered since you (Claude) last yielded, each question restated in full with his answer verbatim. Only where the experimental componentConfig.thread.runApproved.enabled is on, an answered question with a Run: line also gets its thread run-approved command. "No new answers." means checked. Needs componentConfig.thread.sessionBeads (otherwise use thread inbox). Exit 0 read · 1 could not read.',
        (yy) =>
          yy
            .option('all', {
              default: false,
              describe:
                'Every answered question of the session, not only the new ones',
              type: 'boolean' as const,
            })
            .option('session', {
              describe: 'Session id (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadAnswers} = await import('./answers');
          process.exit(
            await runThreadAnswers({
              all: argv.all === true,
              sessionId: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'quota',
        QUOTA_SUMMARY,
        (yy) =>
          yy
            .epilogue(QUOTA_NARRATIVE)
            .option('json', {
              default: false,
              describe:
                'Print the report as one JSON object (epoch ms and ISO times), for scripts',
              type: 'boolean' as const,
            })
            .option('session', {
              describe: 'Session id (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadQuota} = await import('./quota-command');
          process.exit(
            await runThreadQuota({
              json: argv.json === true,
              sessionId: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'status',
        'Before yielding on a work turn: print Part 1 of the status report (generated, ready to paste), what you still have to mark, and what the inbox will say if you stop now. "Nothing to mark." on a question-only turn. SESSION BEADS: DISABLED (exit 0) when componentConfig.thread.sessionBeads is off. --changes prints only what changed since the last report; --report-file writes the full report for Justin to a file; --message puts your reply inside the block as From Claude. Exit 0 printed · 1 no session bead, or the report file not written · 2 --changes with --full, or a message file refused.',
        (yy) =>
          yy
            .epilogue(statusNarrative(helpTracker()))
            .option('changes', {
              default: false,
              describe:
                'In Progress and Questions for you, print only the requests and questions new or changed since the last report Justin saw, each in full, and one line counting the rest. The header, his messages and the footer print as usual. Cannot be used with --full (exit 2)',
              type: 'boolean' as const,
            })
            .option('full', {
              default: false,
              describe:
                'Print every question in full, including the unchanged P2 to P4 ones a repeat report puts on one line (run it when Justin asks for the full report)',
              type: 'boolean' as const,
            })
            .option('message', {
              describe:
                'Your reply to Justin, as a markdown file: shown verbatim inside the block as "## From Claude", after the questions and before the footer, in every form of the report (plain, --full, --changes, --report-file), and stored with the report so thread show and the dashboard show it. Every question id it names (Q131 or BD131) is shown whole: an open one of this session\'s in Questions for you, any other under "## Other questions the message names". A file that cannot be read, is empty, or holds a line made only of 🛑, of ♒ or of 🕉: exit 2, nothing printed or saved. In mod mode (REPORT BY MOD: ON) your own run with it is a plain run: it prints the steps for that mode, not the block, and the message goes nowhere, because the mod puts your final message in the report',
              type: 'string' as const,
            })
            .option('report-file', {
              describe:
                'Also write the full report for Justin to this file, as markdown: every request and question in full, with the new and changed markers, from the 🛑 line through the ♒ line and nothing after it. A file that cannot be written: said on stderr, exit 1. In mod mode (REPORT BY MOD: ON) your own run with it is a plain run: it prints the steps for that mode, writes no file and exits 0, because the mod writes the report and sends it',
              type: 'string' as const,
            })
            .option('session', {
              describe: 'Session id (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadStatus} = await import('./session-report');
          process.exit(
            await runThreadStatus({
              changes: argv.changes === true,
              full: argv.full === true,
              message: argv.message ?? null,
              reportFile: argv['report-file'] ?? null,
              sessionId: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'mod-report',
        'Run by the status-report mod at the end of a turn, never by Claude: decide whether the turn gets a status report, write it, and print ONE JSON line on stdout and nothing else there. {"kind":"report","file":"<absolute path>","chars":<n>} (exit 0): the full report, as thread status --changes --message <answer file> --report-file writes it, is at <threads state dir>/mod-reports/<session id>/report-<YYYY-MM-DD-HHMMSS>.md, latest.json beside it names it, and it is marked shown. {"kind":"none","why":"<reason>"} (exit 0): no report by design. {"kind":"failed","why":"<reason>"} (exit 1): something could not be read or written. Exit 2: a usage error, said on stderr, nothing on stdout.',
        (yy) =>
          yy
            .epilogue(MOD_REPORT_NARRATIVE)
            .option('session', {
              describe: 'The Claude session id whose turn ended (required)',
              type: 'string' as const,
            })
            .option('turn-started', {
              describe: 'When the turn began, ISO 8601 (required)',
              type: 'string' as const,
            })
            .option('turn-ended', {
              describe: 'When the turn ended, ISO 8601 (required)',
              type: 'string' as const,
            })
            .option('answer-file', {
              describe:
                'Claude\'s final text for the turn, as a file (required). It goes into the report under From Claude; an empty file is allowed (the report is Part 1 alone). A pasted status block (the 🛑 line through the ♒ line) is left out, the rest goes in, and the report line carries "stripped":true. Any other line made only of 🛑, of ♒ or of 🕉 is refused: failed, exit 1',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadModReport} = await import('./mod-report');
          process.exit(
            await runThreadModReport({
              answerFile: argv['answer-file'] ?? null,
              sessionId: argv.session ?? null,
              turnEnded: argv['turn-ended'] ?? null,
              turnStarted: argv['turn-started'] ?? null,
            }),
          );
        },
      )
      .command(
        'stage <request> <stages..>',
        'Mark how far a request got: label it stage:<name> for each name (from componentConfig.thread.stages; default code-done, tested, built, link-sent, approved). --unset removes. A name off the ladder is refused with the ladder printed. Needs componentConfig.thread.sessionBeads. Exit 0 marked · 1 not found/failed · 2 usage.',
        (yy) =>
          yy
            .epilogue(STAGE_NARRATIVE)
            .positional('request', {
              describe: 'The request bead id',
              type: 'string' as const,
            })
            .positional('stages', {
              describe: 'One or more stage names from the ladder',
              type: 'string' as const,
            })
            .option('unset', {
              default: false,
              describe: 'Remove these stages instead of marking them',
              type: 'boolean' as const,
            })
            .option('session', {
              describe:
                'Session id whose beads DB to look in first (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadStage} = await import('./session-stage');
          process.exit(
            await runThreadStage({
              request: argv.request ?? null,
              sessionId: argv.session ?? null,
              stages: positionalWords(argv.stages),
              unset: argv.unset === true,
            }),
          );
        },
      )
      .command(
        'note <text..>',
        'Justin’s mark: append a dated line ("- YYYY-MM-DD HH:mm: <text>") to this session’s bead notes. Never a comment. Needs componentConfig.thread.sessionBeads.',
        (yy) =>
          yy
            .positional('text', {
              describe: 'The note. Several words are one note.',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'The session: its session bead id or its claude session id (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadNote} = await import('./session-marks');
          process.exit(
            await runThreadNote({
              session: argv.session ?? null,
              text: positionalWords(argv.text).join(' '),
            }),
          );
        },
      )
      .command(
        'archive [sessionBead]',
        'Justin’s mark: close the session, its open requests and its open questions with "archived: <why>", and label the session bead archived. Your mark is final: beads with open children are closed anyway (br --force) and the children that stay open are listed. Needs componentConfig.thread.sessionBeads. Exit 0 closed · 1 something was not closed · 2 usage.',
        (yy) =>
          yy
            .positional('sessionBead', {
              describe:
                'The session bead id (or the claude session id). Omit for this session.',
              type: 'string' as const,
            })
            .option('reason', {
              describe: 'REQUIRED: why it is archived',
              type: 'string' as const,
            })
            .option('session', {
              describe:
                'Look up by this claude session id instead of the current one (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            })
            .option('stop', {
              default: false,
              describe: STOP_OPTION_TEXT,
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runSessionClose} = await import('./session-marks');
          process.exit(
            await runSessionClose('archive', {
              reason: argv.reason ?? null,
              selector: argv.sessionBead ?? null,
              sessionId: argv.session ?? null,
              stop: argv.stop === true,
            }),
          );
        },
      )
      .command(
        'unmark',
        'Undo Justin’s newest `thread done`, `thread archive`, `thread star`, `unstar` or `flag` (for --session, or the newest of all; --mark <id> names exactly one). A flag mark gets its flag labels back as they were. A done or archive mark: reopen every bead it closed and give each the status it had (in_progress comes back as in_progress), remove the archived label it added, give adopted requests it released their request labels back, and give beads it left with another session this session’s label back. Read from ~/.local/state/justin-threads/marks-undo.jsonl, which done and archive write before they close anything. Exit 0 restored · 1 a br call failed (each id named; the record is kept, so running it again retries) · 2 nothing to undo.',
        (yy) =>
          yy
            .option('session', {
              describe:
                'The session whose mark to undo: its session bead id or its claude session id (default: the newest mark of all)',
              type: 'string' as const,
            })
            .option('mark', {
              describe:
                'The id of one mark to undo, as `thread done` / `thread archive` print it ("Undo: thread unmark --mark <id>"); that mark and no other',
              type: 'string' as const,
            })
            .conflicts('mark', 'session'),
        async (argv) => {
          const {runThreadUnmark} = await import('./session-marks');
          process.exit(
            await runThreadUnmark({
              mark: argv.mark ?? null,
              session: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'read [sessionId]',
        'Justin’s own read mark on a session, kept in ~/.local/state/justin-threads/read-marks.jsonl and separate from Claude Code’s and cmux’s. A session is unread in `thread inbox` (● before its title) when Claude has written since your newest read mark, when you never marked it, or when your newest mark is unread (`thread unread`). --all marks every unread session of the inbox (the last 30 days) read, one record each (R in the threads dashboard). Exit 0 marked · 1 not written · 2 usage.',
        (yy) =>
          yy
            .positional('sessionId', {
              describe: 'The claude session id',
              type: 'string' as const,
            })
            .option('seen', {
              describe:
                'The last assistant activity you saw (ISO); default: the message log’s last assistant line now',
              type: 'string' as const,
            })
            .option('all', {
              default: false,
              describe:
                'Mark every unread session in the inbox read, as of now (home-base-yukaf.14 F7)',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runReadAll, runReadMark} = await import('./read-marks');
          if (argv.all) {
            if (argv.sessionId != null || argv.seen != null) {
              console.error(
                'thread read: --all takes no session id and no --seen',
              );
              process.exit(2);
            }
            process.exit(await runReadAll({cwd: process.cwd()}));
          }
          process.exit(
            runReadMark({
              mark: 'read',
              seen: argv.seen ?? null,
              sessionId: argv.sessionId ?? null,
            }),
          );
        },
      )
      .command(
        'unread <sessionId>',
        'Justin’s own unread mark on a session (see `thread read`): `thread inbox` shows it with ● until you mark it read again. Exit 0 marked · 1 not written · 2 usage.',
        (yy) =>
          yy.positional('sessionId', {
            describe: 'The claude session id',
            type: 'string' as const,
          }),
        async (argv) => {
          const {runReadMark} = await import('./read-marks');
          process.exit(
            runReadMark({
              mark: 'unread',
              seen: null,
              sessionId: argv.sessionId ?? null,
            }),
          );
        },
      )
      .command(
        'dashboard',
        'Open the threads dashboard. --tui: the full-screen terminal dashboard (`bun run threads`; spawned when this is a home-base checkout, otherwise it prints how to run it). --web (EXPERIMENT, home-base-yukaf.11): serve the inbox as a page on 127.0.0.1 and print its URL; each card has Open in cmux, Mark read/unread, Done and Archive buttons and a See more toggle, and every button names the session by id, session bead id and card version, which the server checks against a fresh inbox read before it runs the one command the TUI key runs (a mismatch is refused, 409, with the reason on the page). Actions are logged to ~/.local/state/justin-threads/dashboard-web.jsonl. Without either flag: componentConfig.thread.dashboardUi (default tui). Exit 0 · 1 the TUI could not start · 2 the TUI is not here.',
        (yy) =>
          yy
            .option('web', {
              describe: 'Serve the web page (the experiment)',
              type: 'boolean' as const,
            })
            .option('tui', {
              describe: 'Run the terminal dashboard',
              type: 'boolean' as const,
            })
            .conflicts('web', 'tui')
            .option('days', {
              describe:
                'Web: sessions with activity in the last N days (default 30, like thread inbox)',
              type: 'number' as const,
            })
            .option('port', {
              describe: 'Web: listen on this port (default: any free port)',
              type: 'number' as const,
            })
            .option('open', {
              default: true,
              describe:
                'Web: ask the OS to open the URL in a browser (--no-open only prints it)',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadDashboard} = await import('./dashboard-web');
          process.exit(
            await runThreadDashboard({
              days: argv.days,
              openBrowser: argv.open,
              port: argv.port,
              ui: argv.web === true ? 'web' : argv.tui === true ? 'tui' : null,
            }),
          );
        },
      )
      .command(
        'show [threadId]',
        'Print a thread bead as its status report, plus the CURRENT open asks and Justin’s answers on them. With no id, this session’s thread. With componentConfig.thread.sessionBeads ON: Part 1 live, Claude’s last message, and your messages, for a session bead, a request or question id, or --session.',
        (yy) =>
          yy
            .epilogue(SHOW_V4_NARRATIVE)
            .positional('threadId', {
              describe:
                'Thread bead id (e.g. jl-x7q). Omit for this session. Knob on: a session bead id, a session id, a request/question id, or a chain name (Scorpio), which shows the chain’s newest session.',
              type: 'string' as const,
            })
            // NO default: the legacy handler never read `full` (it prints in
            // full unless --compact), and with the knob on an explicit --full
            // is what uncuts your messages (home-base-vzwbj.4.3).
            .option('full', {
              describe:
                'Legacy: the stored report is printed in full by default (Justin, 2026-10-07); the flag is kept so older habits work. Knob on: print your messages uncut instead of cut at 400 characters.',
              type: 'boolean' as const,
            })
            .option('compact', {
              default: false,
              describe:
                'Print only the must-see part (P0/P1 asks and mistakes). The default until 2026-10-07; now opt-in.',
              type: 'boolean' as const,
            })
            .option('messages', {
              default: false,
              describe:
                'Print the session’s whole message log (every prompt and every Claude yield that capture or the backfill recorded) instead of the report.',
              type: 'boolean' as const,
            })
            .option('session', {
              describe: 'Look up by this session id instead of the current one',
              type: 'string' as const,
            }),
        async (argv) => {
          if (argv.messages !== true && (await sessionBeadsOn())) {
            const report = await import('./session-report');
            // home-base-lasun L5: a chain name shows the chain's newest
            // session; any other selector is unchanged.
            let selector = argv.threadId ?? null;
            if (selector != null) {
              const {newestOfChainName} = await import('./chain-command');
              const newest = newestOfChainName({
                cwd: process.cwd(),
                env: process.env,
                value: selector,
              });
              if (newest.kind === 'failed') {
                console.error(`thread show: ${newest.reason}`);
                process.exit(2);
              }
              if (newest.kind === 'newest') selector = newest.beadId;
            }
            // R8 (home-base-vzwbj.4.9): a legacy thread id v4 cannot resolve
            // falls through to the legacy handler below.
            if (
              !report.routesToLegacyThread({
                cwd: process.cwd(),
                env: process.env,
                selector,
              })
            ) {
              process.exit(
                await report.runSessionShow({
                  full: argv.full === true,
                  selector,
                  sessionId: argv.session ?? null,
                }),
              );
            }
          }
          const {runThreadShow} = await import('./show');
          process.exit(
            await runThreadShow({
              full: argv.compact !== true,
              messages: argv.messages === true,
              sessionId: argv.session ?? null,
              threadId: argv.threadId ?? null,
            }),
          );
        },
      )
      .command(
        'answer [threadId..]',
        'Answer this thread’s open asks. Opens a local page where drafts autosave to disk and no key discards text; --classic walks them in the terminal instead. With componentConfig.thread.sessionBeads ON: walks the session’s open QUESTION beads in this terminal (text answers, Enter skips, d takes the default), or --ask <id> "<text>" answers one; add --relay to answer a question of any session in any repo at its source. Exit 0 recorded · 1 a write failed · 2 nothing recorded / usage · 3 (--relay only) br was stopped during the write, so it may or may not be recorded.',
        (yy) =>
          yy
            .epilogue(`${ANSWER_NARRATIVE}\n${SESSION_ANSWER_NARRATIVE}`)
            .positional('threadId', {
              describe:
                'Thread bead id. Omit for this session’s thread. Knob on: a session bead id, a session id or a question id — or, with --ask, the answer text.',
              type: 'string' as const,
            })
            .option('ask', {
              describe:
                'Knob on: answer this one question bead with the words that follow, no prompt',
              type: 'string' as const,
            })
            .option('classic', {
              default: false,
              describe:
                'The original readline walk in this terminal — the iOS remote-control path',
              type: 'boolean' as const,
            })
            .option('dry-run', {
              default: false,
              describe:
                'With --relay only: run every step of the relay, the fresh read at the source included, and write nothing; prints that nothing was written, then the database, the question and the exact close reason it would write',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe:
                'With --relay only (with or without --dry-run): stdout is one JSON object and nothing else, with the same exit code',
              type: 'boolean' as const,
            })
            .option('latest', {
              default: false,
              describe: 'The most recently reported thread, whatever session',
              type: 'boolean' as const,
            })
            .option('relay', {
              default: false,
              describe:
                'With --ask: answer the question at its source, in whichever repo and session holds it (a Q id such as Q131, the older BD131, or a bead id). Refuses, writing nothing, on no match, two matches, an unreadable database or a question already closed',
              type: 'boolean' as const,
            })
            .option('session', {
              describe: 'Look up by this session id instead of the current one',
              type: 'string' as const,
            })
            .option('ui', {
              choices: ['classic', 'ink', 'web'] as const,
              describe:
                'Override componentConfig.thread.answerUi for this run (default: web)',
              type: 'string' as const,
            }),
        async (argv) => {
          const target = positionalWords(argv.threadId);
          const dryRun = argv['dry-run'] === true;
          const json = argv.json === true;
          const relay = argv.relay === true;
          // home-base-qx61b.1: --dry-run and --json exist only for --relay,
          // so they are refused before anything routes (the walk writes).
          if (dryRun || json) {
            const {relayFlagsMisuse} = await import('./session-answer');
            const misuse = relayFlagsMisuse({dryRun, json, relay});
            if (misuse != null) {
              console.error(`thread answer: ${misuse}`);
              process.exit(2);
            }
          }
          const text = argv.ask != null ? target.join(' ') : null;
          // `<label>: <reason>` on stderr, exit 2; with --relay --json, the
          // JSON object on stdout instead (its reason is the part after the
          // label), so stdout is always one object there.
          const refuse = async (label: string, reason: string) => {
            if (relay && json) {
              const {printRelayJson, relayRefusalJson} = await import(
                './session-answer'
              );
              await printRelayJson(relayRefusalJson({reason, text}));
            } else console.error(`${label}: ${reason}`);
            process.exit(2);
          };
          if (relay && argv.ask == null) {
            await refuse(
              'thread answer --relay',
              'needs --ask <Q n | question bead id> "<answer>"',
            );
          }
          // R8 (home-base-vzwbj.4.9): a legacy thread id v4 cannot resolve
          // goes to the legacy answer flow below, knob on or off.
          const legacy =
            argv.ask == null &&
            (await import('./session-report')).routesToLegacyThread({
              cwd: process.cwd(),
              env: process.env,
              selector: target[0] ?? null,
            });
          if (!legacy && (await sessionBeadsOn())) {
            const {runSessionAnswer} = await import('./session-answer');
            process.exit(
              await runSessionAnswer({
                ask: argv.ask ?? null,
                dryRun,
                json,
                relay,
                selector: argv.ask != null ? null : (target[0] ?? null),
                sessionId: argv.session ?? null,
                text,
              }),
            );
          }
          if (argv.ask != null) {
            await refuse(
              'thread answer --ask',
              'needs componentConfig.thread.sessionBeads (status report v4); with it off, run thread answer without --ask',
            );
          }
          const {runThreadAnswerUi} = await import('./answer-ui');
          process.exit(
            await runThreadAnswerUi({
              classic: argv.classic === true,
              latest: argv.latest === true,
              sessionId: argv.session ?? null,
              threadId: target[0] ?? null,
              ui: (argv.ui as string | undefined) ?? null,
            }),
          );
        },
      )
      .command(
        'inbox [threadId]',
        'With componentConfig.thread.sessionBeads ON: your dashboard — every session you started (last 30 days) as one card each, newest activity first, after a summary that counts the sessions per section (Unsent text in the input box — text typed and never sent, recorded by `thread drafts scan` —, Needs you, To land, Stopped with work open, Check by hand, Working, Handed off or past wind-down notice, Answered, Done with questions for you, Not tracked; --all adds Done and Archived). Each card says what you asked for, where it stands (status and the git facts that matter), the ONE thing you need to do, any optional questions and how to resume it. Not tracked: every other Claude Code session under ~/Dev in the window (no session bead; found the way `repo-status repos` finds them), shown from facts only — a full card when something is open (a branch not merged, uncommitted files, working now, past its wind-down notice, a blocking question in its old report) or could not be read, else one line saying nothing open was found. Working means its last record is under 3 minutes old, or one of its helper agents (subagents) is still in flight with a record under 15 minutes old, so a helper inside one long tool call, or waiting on a background shell it started, keeps it Working; a helper that was killed keeps it Working for up to 15 minutes. A helper in flight whose newest record is 15 minutes to 2 hours old may be waiting on a long command or may have died, so a session that would otherwise read Stopped with work open, To land, Answered or Done (unless Justin marked it done or archived) reads Check by hand instead, naming when the helper last wrote; from 2 hours on, the helper no longer counts. --by-status groups the cards by section, --by-repo by repo. A session that cannot be read is a ❔ card, never dropped. Knob OFF (legacy): what Justin answered or skipped since the last report, each ask restated in full. Marks nothing.',
        (yy) =>
          yy
            .positional('threadId', {
              describe:
                'Legacy only: thread bead id. Omit for this session’s thread.',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe:
                'Print the inbox as JSON (knob on: one record per session, newest first — its card with every field, the action line and its rule, the section, the git facts, `tracked` and `display` (card or line), and the session model with the message log summarised, or for an untracked session the facts it was read from — plus the summary counts, and `timings`: the wall time of each phase of this run, the child processes each one started, and the five slowest session loads)',
              type: 'boolean' as const,
            })
            .option('days', {
              default: 30,
              describe:
                'Knob on: sessions with activity in the last N days (an undated tracked session is always listed; an untracked one is in the window when its transcript was last written inside it). Some older sessions are always shown — waiting on you, unsent text, export behind, unknown, could not be loaded, with an FYI or answer you have not archived — and they are listed last, under headings such as "Older than 5 days, waiting on you (34)", except a session with unsent text, which is listed with the other unsent text (first, under ✍️, with --by-status) and counted on the ✍️ line of the summary; in --json each says why in `olderShown`, and `olderShownCounts` counts those sessions per reason (0 for a reason with none)',
              type: 'number' as const,
            })
            .option('idle-for', {
              describe:
                'Knob on: only sessions with no activity for at least this long: a whole number and h, d or w (24h, 3d, 2w); exactly that long counts. With --days it gives a band (active within --days, idle for at least --idle-for). A session whose last activity cannot be dated is never counted as idle: it is left out and named. --json adds `idleMs` to every session (null when undated) and `idleFor` (what it left out). Exit 2 on a bad value',
              type: 'string' as const,
            })
            .option('all', {
              default: false,
              describe: 'Knob on: include the Done and Archived sections',
              type: 'boolean' as const,
            })
            // No `default: false` on these two: yargs counts a default as
            // given, and `.conflicts` would then refuse every run.
            .option('by-status', {
              describe:
                'Knob on: group the cards by section (Unsent text in the input box first, then Needs you), newest first inside each',
              type: 'boolean' as const,
            })
            .option('by-repo', {
              describe:
                'Knob on: group the cards by repo, newest first inside each',
              type: 'boolean' as const,
            })
            .conflicts('by-status', 'by-repo')
            // No `default: false`: yargs counts a default as given (above).
            .option('before-restart', {
              describe:
                'Knob on: only the sessions that were in a cmux tab before the last restart (the Mac boot or cmux launch; `thread tabs before-restart` says which and lists the tabs), grouped by what they are now — restore failed (the tab shows the restore error cmux printed), its tab is back with a shell (no error shown), its tab runs another Claude session, not restored (the tab is gone), unknown (something could not be read; never shown as not restored), running again — with counts, newest activity first inside each. A Claude process outside any cmux tab (on a terminal no tab reports, as cmux keeps a closed tab’s processes, or on none) counts too: one that names a session (its --resume or --session-id, cmux’s hook store, or `claude agents --json`) makes that session running again; one that names none keeps the sessions of its repo unknown where their tab is gone (any session when its directory cannot be read), as a live Claude tab the tools cannot match does; `claude -p` naming no session, claude subcommands that are not a session (daemon, agents) and the unclaimed background spare hold none. Each one that bears on the list is named under the counts. Never hides one of them by age; one the inbox has no card for is a line naming its tab. With --json: the same JSON as always, whose `beforeRestart` lists them. Sandbox off: it reads ps, sysctl, the cmux socket and the screens of tabs whose session does not run (in memory only)',
              type: 'boolean' as const,
            })
            .conflicts('before-restart', ['by-status', 'by-repo'])
            // home-base-kwand.9 (G5). No `default: false` (see above).
            .option('unfinished', {
              describe:
                'Knob on: one row per handoff chain with an unfinished request (a request that is not closed, in any session of the chain; a request two sessions hold counts once), the chain shown as its newest session, which must not be done, archived or handed off. Each row: why it sits where it is, its last activity, the chain’s unfinished requests, its open questions, its sessions, and how to resume it. A chain whose requests could not be read is listed and says so. Same chains and counts as the threads dashboard’s "unfinished" grouping. Within --days (default 30; sessions waiting on you are never hidden by age); --repo applies. With --json: {days, sort, order, totals: {chains, unfinishedRequests, openQuestions, sessions, requestsUnknownChains}, hiddenByAge, unplaced, chains: [{sessionId, beadId, chainName, title, repo, section, lastActivityAt, flags, counts: {unfinishedRequests, openQuestions, sessions}, requestsUnknown, outside, reason: {tier, text}, resume, sessionIds}]}',
              type: 'boolean' as const,
            })
            .option('sort', {
              choices: ['importance', 'activity'] as const,
              describe:
                'With --unfinished: importance (the default) is the reopen order — starred, then waiting on you (an open P0 question, or Needs you), then ready for you to land or an open P1 to P3 question, then cut off mid-turn, then the rest, newest activity first inside each; activity is newest activity first',
              type: 'string' as const,
            })
            .implies('sort', 'unfinished')
            .conflicts('unfinished', [
              'by-status',
              'by-repo',
              'before-restart',
              'idle-for',
            ])
            .option('flat', {
              default: false,
              describe:
                'Knob on: the default one newest-first list (kept so older invocations still work)',
              type: 'boolean' as const,
            })
            .option('repo', {
              describe:
                'Knob on: only this repo (its name, as git names it, or a checkout path)',
              type: 'string' as const,
            })
            .option('latest', {
              default: false,
              describe: 'The most recently reported thread, whatever session',
              type: 'boolean' as const,
            })
            .option('session', {
              describe: 'Look up by this session id instead of the current one',
              type: 'string' as const,
            }),
        async (argv) => {
          if (await sessionBeadsOn()) {
            const {runSessionInbox} = await import('./session-inbox');
            process.exit(
              await runSessionInbox({
                all: argv.all === true,
                beforeRestart: argv['before-restart'] === true,
                days: argv.days,
                idleFor: argv['idle-for'] ?? null,
                json: argv.json === true,
                order:
                  argv['by-status'] === true
                    ? 'status'
                    : argv['by-repo'] === true
                      ? 'repo'
                      : 'recent',
                repo: argv.repo ?? null,
                sort: argv.sort === 'activity' ? 'activity' : 'importance',
                unfinished: argv.unfinished === true,
              }),
            );
          }
          const {runThreadInbox} = await import('./inbox');
          process.exit(
            await runThreadInbox({
              json: argv.json === true,
              latest: argv.latest === true,
              sessionId: argv.session ?? null,
              threadId: argv.threadId ?? null,
            }),
          );
        },
      )
      .command(
        'board',
        'Drains the report spool, prints the threads repo’s uncommitted and unpushed backlog, and points to the session dashboard: `threads` (full screen) or `thread inbox` (text). The old per-thread list of September reports is still here under a flag: --recent for newest first, --all for every thread grouped by repo, --open-asks for everything waiting on you, --json for the data.',
        (yy) =>
          yy
            .option('all', {
              default: false,
              describe:
                'The old per-thread list grouped by repo, with the folded-away threads too — otherwise a thread another session took over, and a session `thread backfill` recorded, are both hidden (unless they still have open asks). With --recent, the flat list with them included.',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print the board as JSON',
              type: 'boolean' as const,
            })
            .option('open-asks', {
              default: false,
              describe: 'Every open ask across all threads, blocking first',
              type: 'boolean' as const,
            })
            .option('recent', {
              default: false,
              describe: 'A flat list, newest report first',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadBoard} = await import('./board');
          process.exit(
            await runThreadBoard({
              includeBackfilled: argv.all === true,
              includeContinued: argv.all === true,
              json: argv.json === true,
              view:
                argv['open-asks'] === true
                  ? 'openAsks'
                  : argv.recent === true
                    ? 'recent'
                    : 'repo',
            }),
          );
        },
      )
      .command(
        'backfill',
        'A thread bead for every Claude Code session of the last 30 days that never reported, read from the transcripts Claude Code already wrote. Idempotent; run it as often as you like.',
        (yy) =>
          yy
            .epilogue(BACKFILL_NARRATIVE)
            .option('days', {
              default: 30,
              describe:
                'How far back to look. A session is in the window when its LAST RECORD (never the file mtime) is inside it.',
              type: 'number' as const,
            })
            .option('dry-run', {
              default: false,
              describe:
                'Say what would be created and refreshed; write nothing, to bd or to git',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print the summary as JSON, including every skip count',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadBackfill} = await import('./backfill');
          process.exit(
            await runThreadBackfill({
              days: argv.days,
              dryRun: argv['dry-run'] === true,
              json: argv.json === true,
            }),
          );
        },
      )
      .command(
        // `[sessionId]`, not `<sessionId>`: a missing id must exit 2 (bad
        // arguments, home-base-zati3.2), and yargs' own failure exits 1.
        'merge-duplicates [sessionId]',
        "Merges a session's duplicate thread beads into one, keeping the one that holds the session's real data. A DRY RUN unless --yes: it prints every thread bead carrying the session, which it keeps and why, what it would write, and the exact --yes command. The session id is required. Exit 0 merged, nothing to merge, or dry run shown · 1 a read, write, save or the final check failed (it says what was and was not written) · 2 no session id or not one · 3 refused, nothing written.",
        (yy) =>
          yy
            .epilogue(MERGE_DUPLICATES_NARRATIVE)
            .positional('sessionId', {
              describe:
                'The Claude Code session id whose thread beads to merge (required)',
              type: 'string' as const,
            })
            .option('yes', {
              default: false,
              describe:
                'Write: save, close and detach each bead merged away, then commit and push the threads repo. Without it nothing is written.',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runMergeDuplicates} = await import('./merge-duplicates');
          process.exit(
            await runMergeDuplicates({
              sessionId: argv.sessionId ?? null,
              yes: argv.yes === true,
            }),
          );
        },
      )
      .command(
        'drafts [action] [sessionIds..]',
        'Unsent text in Claude Code input boxes. `thread drafts` lists what is stored and still unsent; `thread drafts scan` reads every open cmux pane and updates the store; `thread drafts dismiss <session id…>` marks stored text you no longer want as cleared (the text stays in the file); `thread drafts hook` is the hourly hook that starts the scan (see THE HOURLY SCAN below). Exit 0 read · 1 something failed (named) · 2 cmux unreachable or no session id given, nothing written. The hook always exits 0.',
        (yy) =>
          yy
            .epilogue(DRAFTS_NARRATIVE)
            .positional('action', {
              choices: ['scan', 'dismiss', 'hook'] as const,
              describe:
                'scan: read every cmux pane and record the unsent text in each Claude input box. dismiss: clear the stored text of the sessions named after it. hook: the UserPromptSubmit and Stop hook that starts a scan once an hour (reads the payload on stdin). Omit to list what is stored.',
              type: 'string' as const,
            })
            .option('trigger', {
              choices: ['hook', 'manual'] as const,
              default: 'manual' as const,
              describe:
                'scan only: what started this run, for the run log. The hook passes hook, which also stops the scan after 2 minutes.',
              type: 'string' as const,
            })
            .option('explain', {
              default: false,
              describe:
                'hook only: say what the hook decided on stderr (it prints nothing otherwise)',
              type: 'boolean' as const,
            })
            .positional('sessionIds', {
              array: true,
              describe:
                'dismiss only: the claude session ids whose text to clear',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print the result as JSON',
              type: 'boolean' as const,
            }),
        async (argv) => {
          if (argv.action === 'hook') {
            // home-base-fmf1n D2: the hot path loads only its own module.
            const {runThreadDraftsHook} = await import('./drafts-scan-hook');
            process.exit(
              await runThreadDraftsHook({explain: argv.explain === true}),
            );
          }
          const {
            runThreadDraftsDismiss,
            runThreadDraftsList,
            runThreadDraftsScan,
          } = await import('./drafts-scan');
          const json = argv.json === true;
          const ids = (argv.sessionIds ?? []).map(String);
          if (argv.action !== 'dismiss' && ids.length > 0) {
            console.error(
              `thread drafts: session ids are taken by dismiss only (got: ${ids.join(' ')})`,
            );
            process.exit(2);
          }
          process.exit(
            argv.action === 'scan'
              ? await runThreadDraftsScan({
                  json,
                  trigger: argv.trigger === 'hook' ? 'hook' : 'manual',
                })
              : argv.action === 'dismiss'
                ? runThreadDraftsDismiss({json, sessionIds: ids})
                : await runThreadDraftsList({json}),
          );
        },
      )
      .command(
        'tabs [action]',
        "What was open in cmux, from cmux's own saved session files. `thread tabs record` appends the open windows, workspaces and tabs to the tab records (hourly from chores); `thread tabs before-restart` lists what was open before the last Mac boot or cmux launch. Exit 0 done (or record is off) · 1 failed, named · 2 bad arguments.",
        (yy) =>
          yy
            .epilogue(TABS_NARRATIVE)
            // No yargs `choices`: its refusal exits 1 through the CLI-wide
            // failure handler, and a bad action here must exit 2 (kwand.1).
            .positional('action', {
              describe:
                "record: read cmux's session files and append a tab record. before-restart: list what was open before the last restart.",
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print the result as JSON',
              type: 'boolean' as const,
            }),
        async (argv) => {
          if (argv.action !== 'record' && argv.action !== 'before-restart') {
            console.error(
              `thread tabs: unknown action "${String(argv.action)}"; use record or before-restart (see thread tabs --help). Nothing was read or written.`,
            );
            process.exit(2);
          }
          const {runThreadTabsBeforeRestart, runThreadTabsRecord} =
            await import('./tab-record-command');
          const json = argv.json === true;
          process.exit(
            argv.action === 'record'
              ? await runThreadTabsRecord({json})
              : await runThreadTabsBeforeRestart({json}),
          );
        },
      )
      .command(
        'search <query..>',
        'Find the session in which a phrase was written. Searches every thread bead (the three verbatim messages, the title, the stored report), every archived report JSON and every message log; groups the matching sessions by handoff chain, each chain with its newest session and the command that resumes it, then each session with its repo, age, title, session id and the matching snippet. --by-session prints one row per session instead.',
        (yy) =>
          yy
            .epilogue(SEARCH_NARRATIVE)
            .positional('query', {
              describe:
                'The phrase to look for. Several words are ONE phrase, not separate terms.',
              type: 'string' as const,
            })
            .option('days', {
              describe:
                'Only sessions whose LAST ACTIVITY is within this many days (default: all of them). This is when the session was last used, not when the matching words were written: for that, use --written-since.',
              type: 'number' as const,
            })
            // home-base-c82t4.2 (D3): one or more projects.
            .option('repo', {
              describe:
                'Only sessions of this project: a folder name under ~/Dev or its project tag, any case (life, shortcut-helpers, SHORTCUTS). Repeat the flag or comma-separate for several. An unknown name exits 2 and lists the known projects. A session that records no repo is placed by where it ran; one that records no location at all is left out and counted.',
              type: 'string' as const,
            })
            // home-base-c82t4.2 (D4): when the matching words were written.
            .option('written-since', {
              describe:
                'Only matches whose words were WRITTEN at or after this point: 24h, 3d, 2w, or a date YYYY-MM-DD (local midnight). A log line is dated by when it was said, an archived report by when it was written, a bead message by its stamp. A session that matches only in undated text (title, notes, the bead body) is left out and counted. A bad value exits 2.',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe:
                'Print the rows, the counts and any read failure as JSON. Snippets are unstyled.',
              type: 'boolean' as const,
            })
            .option('limit', {
              default: 20,
              describe:
                'How many chains to print (with --by-session: how many sessions). 0 prints every match.',
              type: 'number' as const,
            })
            // home-base-lasun L1, L2.
            .option('by-session', {
              default: false,
              describe:
                'One row per session, newest first, as before chains were grouped: no chain blocks, and --limit counts sessions',
              type: 'boolean' as const,
            })
            .option('chain', {
              describe:
                'Only the sessions of one handoff chain: a chain name (Scorpio, "Scorpio II", Scorpio_II), any session bead in it, or a Claude session id (the first 8 or more characters will do when only one session starts with them), as thread messages --chain takes it',
              type: 'string' as const,
            })
            .option('regex', {
              default: false,
              describe:
                'Treat the query as a JS regular expression instead of a literal phrase',
              type: 'boolean' as const,
            })
            .option('all-matches', {
              default: false,
              describe:
                'Print a snippet for every place the phrase matched in a session, instead of the first three plus a count',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadSearch} = await import('./search');
          const words = (argv.query as string[] | string | undefined) ?? [];
          // A repeated --repo arrives as an array. It is not declared as one,
          // because an array option would swallow the query words after it.
          const repo: unknown = argv.repo;
          const repos =
            repo == null
              ? []
              : (Array.isArray(repo) ? repo : [repo]).map(String);
          const since: unknown = argv['written-since'];
          process.exit(
            await runThreadSearch({
              allMatches: argv['all-matches'] === true,
              bySession: argv['by-session'] === true,
              chain: argv.chain ?? null,
              days: argv.days ?? null,
              json: argv.json === true,
              limit: argv.limit,
              query: (Array.isArray(words) ? words : [words]).join(' '),
              regex: argv.regex === true,
              repos,
              // Given twice, the two values join and are refused (exit 2).
              writtenSince:
                since == null ? null : [since].flat().map(String).join(','),
            }),
          );
        },
      )
      .command(
        // home-base-z7o2m D2, D5, D6.
        'messages [query..]',
        "Print every message Justin typed in this session and in the sessions before it in its handoff chain: his words only, never Claude's replies. Filter by words or a regex, by date or count; --context <id> shows one message with the replies around it; --annotate adds what Claude did with each.",
        (yy) =>
          yy
            .epilogue(MESSAGES_NARRATIVE)
            .positional('query', {
              describe:
                'Only messages that contain this phrase (case-insensitive; several words are ONE phrase, and a space matches any run of whitespace), as `thread search` matches.',
              type: 'string' as const,
            })
            .option('chain', {
              describe:
                'Another chain, all of it: a chain name (Scorpio, "Scorpio II", Scorpio_II), any session bead in it, or a Claude session id (the first 8 or more characters will do when only one session starts with them). Without it: the current session (CLAUDE_CODE_SESSION_ID) and every session before it.',
              type: 'string' as const,
            })
            .option('sessions', {
              describe:
                'Only the n sessions of the chain that end at the current session (or at the one --chain names), oldest first: 3 is this session and the 2 before it. A positive whole number; anything else exits 2.',
              type: 'string' as const,
            })
            .option('regex', {
              default: false,
              describe:
                'Treat the query as a JS regular expression (case-insensitive) instead of a literal phrase',
              type: 'boolean' as const,
            })
            .option('written-since', {
              describe:
                'Only messages written at or after this point: 24h, 3d, 2w, or a date YYYY-MM-DD (local midnight). A message whose log line has no time is left out and counted.',
              type: 'string' as const,
            })
            .option('limit', {
              describe:
                'Keep only the newest n matching messages. 0 or none keeps every one.',
              type: 'number' as const,
            })
            .option('newest-first', {
              default: false,
              describe:
                'Print the newest message first (default: oldest first)',
              type: 'boolean' as const,
            })
            .option('annotate', {
              default: false,
              describe:
                "Under each message, what Claude did before his next one (requests filed, questions asked, answers recorded, sessions started, messages sent, beads changed, commits, files edited, subagents) and the first lines of Claude's reply, read from the session's transcript",
              type: 'boolean' as const,
            })
            .option('context', {
              describe:
                "Print one message (its id, such as f7a1dceb.4) with the message-log lines around it, his and Claude's, each marked by who wrote it",
              type: 'string' as const,
            })
            .option('before', {
              default: 2,
              describe: 'With --context: how many log lines before it',
              type: 'number' as const,
            })
            .option('after', {
              default: 5,
              describe: 'With --context: how many log lines after it',
              type: 'number' as const,
            })
            .option('json', {
              default: false,
              describe:
                'Print the chain, the counts, the messages and any problem as JSON',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadMessages} = await import('./messages-command');
          const words = (argv.query as string[] | string | undefined) ?? [];
          const text = (Array.isArray(words) ? words : [words]).join(' ');
          const since: unknown = argv['written-since'];
          process.exit(
            await runThreadMessages({
              after: argv.after,
              annotate: argv.annotate === true,
              before: argv.before,
              chain: argv.chain ?? null,
              context: argv.context ?? null,
              json: argv.json === true,
              limit: argv.limit ?? null,
              newestFirst: argv['newest-first'] === true,
              query: text === '' ? null : text,
              regex: argv.regex === true,
              sessions: argv.sessions ?? null,
              writtenSince:
                since == null ? null : [since].flat().map(String).join(','),
            }),
          );
        },
      )
      .command(
        // home-base-c82t4.1 (D1, D2): one project's latest sessions.
        ['sessions <project>', 'latest <project>'],
        'What are my latest sessions in the X project? Lists one project’s sessions newest first, each with its title, when it was last active, its status and a resume command that works from any directory. The project is a folder name under ~/Dev or its tag, in any case (shortcut-helpers, SHORTCUTS and [shortcuts] are the same project). Done and archived sessions are included, and there is no age window unless --since is given. Exit 0 listed · 1 the project has no sessions · 2 unknown project, or something could not be read so the list may be incomplete.',
        (yy) =>
          yy
            .positional('project', {
              describe:
                'A folder name under ~/Dev (life, shortcut-helpers) or its project tag (SHORTCUTS), any case',
              type: 'string' as const,
            })
            .option('limit', {
              default: 5,
              describe:
                'How many sessions to print, newest first. 0 prints every one.',
              type: 'number' as const,
            })
            .option('since', {
              describe:
                'Only sessions active within this long: 24h, 3d or 2w (default: no limit)',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe:
                'Print the project, the counts, the shown rows and anything that could not be read as JSON',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadSessions} = await import('./sessions-list');
          process.exit(
            await runThreadSessions({
              json: argv.json === true,
              limit: argv.limit,
              project: String(argv.project ?? ''),
              since: argv.since ?? null,
            }),
          );
        },
      )
      .command(
        'holders <bead>',
        'Which sessions already hold this bead (its sid: labels), in any repo, and how far each got: status, stages, the first line of its notes, and each session’s inbox status and resume command. Read-only. Run it before asking Justin to start a session for a bead, or before starting work on one. Exit 0 found · 1 a DB could not be read and the bead was not found elsewhere · 2 not found.',
        (yy) =>
          yy
            .positional('bead', {
              describe: 'A bead id, e.g. bac-fn0a',
              type: 'string' as const,
            })
            .option('db', {
              describe:
                'Look only in this beads DB (default: this directory’s, then every DB the sessions index names)',
              type: 'string' as const,
            })
            .epilogue(
              'Built after 2026-11-08 (home-base-5uu56.2.3), when a session asked Justin to start a session for a bead another session had already built and merged. Run it with the Claude Code sandbox off when the bead may be in another repo: the sandbox cannot open another repo’s beads DB.',
            ),
        async (argv) => {
          const {runThreadHolders} = await import('./holders');
          process.exit(
            await runThreadHolders({
              beadId: argv.bead ?? '',
              db: argv.db ?? null,
            }),
          );
        },
      )
      .command(
        'questions',
        'One session chain’s open questions, read-only: the set `thread status` prints under "Questions for you", most urgent first (priority, then oldest). Each: id (Q583, or the bead id when it has none), bead, priority, title, form, the recommended option, when it was filed. Read by the open-questions mod (home-base mods/open-questions). Exit 0 listed (or the session has no session bead: tracked false) · 1 could not read, the reason on stderr and nothing on stdout.',
        (yy) =>
          yy
            .option('json', {
              default: false,
              describe:
                'Print one JSON line: {ok, tracked, mayor, sessionId, questions: [{id, beadId, priority, title, form, recommended: {letter, label} | null, createdAt}]}. A session with no session bead prints tracked false, mayor false and no questions. mayor is true when the session bead carries session-role:mayor (thread mark --mayor), the mark the status report reads; a mark that cannot be read exits 1.',
              type: 'boolean' as const,
            })
            .option('session', {
              describe:
                'The Claude session id whose chain to read (default: $CLAUDE_CODE_SESSION_ID)',
              type: 'string' as const,
            })
            .epilogue(
              'Built for home-base-5igc3.95.1 (decision D4 of home-base-5igc3.95). It reads the sessions index and the beads exports it names, never the beads databases, so it costs one file read per database. A question carried over by a handoff carries the successor’s sid: label, so the newest session of a chain lists the whole chain’s open questions. An export that cannot be read, a session bead missing from its export, or a corrupt sessions index line naming the session is a failure (exit 1), never an empty list. A question whose description does not parse is listed with form and recommended null.',
            ),
        async (argv) => {
          const {runThreadQuestions} = await import('./open-questions');
          process.exit(
            runThreadQuestions({
              json: argv.json === true,
              sessionId: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'estimate <goal>',
        'Record what you expect a goal (a request or epic bead) to cost, in dollars at list price with subagents included, and why. Appends one line to <threads state dir>/budget/estimates.jsonl; a re-estimate is a new line. Observe only: nothing is refused or slowed by it. Exit 0 recorded · 1 the goal could not be checked or the line could not be written · 2 refused, nothing written · 3 the knob is off, nothing written.',
        (yy) =>
          yy
            .positional('goal', {
              describe:
                'The goal bead, e.g. home-base-5pvrz. It must exist in this checkout’s beads export or in a DB the sessions index names.',
              type: 'string' as const,
            })
            .option('usd', {
              describe:
                'Your estimate in dollars at list price, subagents included (a positive number)',
              type: 'string' as const,
            })
            .option('sessions', {
              describe:
                'How many main sessions you expect, handoffs included (a positive whole number; optional)',
              type: 'string' as const,
            })
            .option('basis', {
              describe: 'Why this number (required, not empty)',
              type: 'string' as const,
            })
            .epilogue(
              `A GOOD BASIS names three things:

  1. What the work is: its scope, how many parts, what is unknown.

  2. Which past goals it resembles, and what those cost.

  3. How many sessions and players you expect.

Past costs: \`bun run claude-usage work --days 30\` in home-base lists what finished goals cost, per goal, per repo and per role (a player's median, a conductor session's median, a finished goal's median and 90th percentile).

See it against the actual: \`bun run justin-sdk thread estimates --goal <goal>\`.

The line holds: at, goal, repo, beadsDir, usd, sessions, basis, sessionId (CLAUDE_CODE_SESSION_ID, or null) and sessionBeadId. Nothing else is written: no bead, no label, no thread record. A subagent shares its parent's session id, so a line it wrote would name the parent.

Knob: componentConfig.thread.budget.estimates, default true (\`justin-sdk config schema\`). Off, this exits 3 and writes nothing.

Built for home-base-5pvrz.2 (epic home-base-5pvrz D6, 2026-12-03).`,
            ),
        async (argv) => {
          const {runThreadEstimate} = await import('./estimates-ledger');
          process.exit(
            await runThreadEstimate({
              basis: argv.basis ?? null,
              goal: argv.goal ?? '',
              sessions: argv.sessions ?? null,
              usd: argv.usd ?? null,
            }),
          );
        },
      )
      .command(
        'estimates',
        'Each estimated goal: its first and latest estimate beside the actual, measured now from the transcripts of the sessions goal attribution ties to it (never stored). Read-only. Exit 0 read · 1 the ledger, a ledger line or a goal bead could not be read.',
        (yy) =>
          yy
            .option('goal', {
              describe: 'Only this goal bead',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print the ledger, each goal and its actual as JSON',
              type: 'boolean' as const,
            })
            .epilogue(
              `THE ACTUAL (epic home-base-5pvrz D1, D2):

  1. Candidates: the goal bead's sid: sessions, and every member of each one's handoff chain.

  2. Goal attribution keeps the candidates whose chain's goal is this bead: its overarching request, else the chain's only request. A mayor chain is never tied.

  3. Each kept session is priced at list price over its main transcript and its subagent transcripts, every request once.

It reads "at least $X", with each reason, when a transcript is missing or unreadable, a model has no list price, the sessions index cannot be read, or a candidate's chain or requests could not be read. Candidates left out are counted with their reason.

It should equal \`bun run claude-usage work --all\`'s figure for the same goal when no session of it is running and every session is inside work's window.

A malformed ledger line is listed with its line number. The ledger is read whatever componentConfig.thread.budget.estimates says.

Built for home-base-5pvrz.2 (epic home-base-5pvrz D6, 2026-12-03).`,
            ),
        async (argv) => {
          const {runThreadEstimates} = await import('./estimates-view');
          process.exit(
            await runThreadEstimates({
              goal: argv.goal ?? null,
              json: argv.json === true,
            }),
          );
        },
      )
      .command(
        'budget',
        'Each session chain’s spend against its budget, and the ask for more (home-base-5pvrz.3). Bare, it is `budget status`. Subcommands: status, ask, approve, deny, grant, and the hook (home-base-5pvrz.4); each has its own --help.',
        (yy) =>
          budgetStatusOptions(yy)
            .command(
              'status',
              'Every session chain with a request in the last N days: project, title, mayor or not, spent, budget, percent, attended, pending asks; highest percent first. Read-only, apart from the pricing cache. Exit 0 read · 1 a ledger or a ledger line could not be read · 2 bad --days.',
              (y3) => budgetStatusOptions(y3).epilogue(BUDGET_STATUS_NARRATIVE),
              async (argv) => {
                process.exit(await runBudgetStatusFromArgv(argv));
              },
            )
            .command(
              'ask',
              'Ask Justin for more budget for this session’s chain. Appends one ask (id B101 and up) to <threads state dir>/budget/asks.jsonl and prints the push text to send. It never stops the session. Exit 0 filed · 1 not in a chain, or not written · 2 refused, nothing written · 3 mode off, nothing written.',
              (y3) =>
                y3
                  .option('usd', {
                    describe:
                      'Dollars more you ask for, at list price, subagents included (a positive number)',
                    type: 'string' as const,
                  })
                  .option('why', {
                    describe:
                      'What it will build, why it is worth it, and how the estimate was made (required)',
                    type: 'string' as const,
                  })
                  .epilogue(BUDGET_ASK_NARRATIVE),
              async (argv) => {
                const {runBudgetAsk, runThreadBudgetCommand} = await import(
                  './budget-command'
                );
                process.exit(
                  await runThreadBudgetCommand((context) =>
                    runBudgetAsk(context, {
                      usd: argv.usd ?? null,
                      why: argv.why ?? null,
                    }),
                  ),
                );
              },
            )
            .command(
              'approve <id>',
              'Justin’s, through /budget or his own terminal: approve a budget ask and grant its amount (or --usd), to the lifetime budget or, with --weekly, to this week’s. Refuses unless this session’s latest typed line is a /budget command or stdin and stdout are both terminals. Exit 0 approved · 1 not written · 2 no such ask, already decided, a bad --usd or --weekly with no weekly budget · 3 refused, nothing written.',
              (y3) =>
                y3
                  .positional('id', {
                    describe: 'The ask id, e.g. B101',
                    type: 'string' as const,
                  })
                  .option('usd', {
                    describe:
                      'Grant this many dollars instead of the amount asked',
                    type: 'string' as const,
                  })
                  .option('weekly', {
                    default: false,
                    describe:
                      'Grant to the chain’s weekly budget, for the current usage week only',
                    type: 'boolean' as const,
                  })
                  .epilogue(BUDGET_DECIDE_NARRATIVE),
              async (argv) => {
                const {runBudgetApprove, runThreadBudgetCommand} = await import(
                  './budget-command'
                );
                process.exit(
                  await runThreadBudgetCommand((context) =>
                    runBudgetApprove(context, {
                      id: argv.id ?? '',
                      usd: argv.usd ?? null,
                      weekly: argv.weekly,
                    }),
                  ),
                );
              },
            )
            .command(
              'deny <id>',
              'Justin’s, through /budget or his own terminal: deny a budget ask. Refuses unless this session’s latest typed line is a /budget command or stdin and stdout are both terminals. Exit 0 denied · 1 not written · 2 no such ask or already decided · 3 refused, nothing written.',
              (y3) =>
                y3
                  .positional('id', {
                    describe: 'The ask id, e.g. B101',
                    type: 'string' as const,
                  })
                  .epilogue(BUDGET_DECIDE_NARRATIVE),
              async (argv) => {
                const {runBudgetDeny, runThreadBudgetCommand} = await import(
                  './budget-command'
                );
                process.exit(
                  await runThreadBudgetCommand((context) =>
                    runBudgetDeny(context, {id: argv.id ?? ''}),
                  ),
                );
              },
            )
            .command(
              'grant <target>',
              'Justin’s, through /budget or his own terminal: give a chain more budget without an ask, lifetime or, with --weekly, for the current usage week only. The target is a session id, a session bead or a chain root. Refuses unless this session’s latest typed line is a /budget command or stdin and stdout are both terminals. Exit 0 granted · 1 the chain could not be walked or not written · 2 bad --usd, no such session or bead, or --weekly with no weekly budget · 3 refused, nothing written.',
              (y3) =>
                y3
                  .positional('target', {
                    describe:
                      'A session id, a session bead or a chain root bead',
                    type: 'string' as const,
                  })
                  .option('usd', {
                    describe: 'Dollars to grant (a positive number)',
                    type: 'string' as const,
                  })
                  .option('note', {
                    describe: 'Why, in a few words (optional)',
                    type: 'string' as const,
                  })
                  .option('weekly', {
                    default: false,
                    describe:
                      'Grant to the chain’s weekly budget, for the current usage week only',
                    type: 'boolean' as const,
                  })
                  .epilogue(BUDGET_DECIDE_NARRATIVE),
              async (argv) => {
                const {runBudgetGrant, runThreadBudgetCommand} = await import(
                  './budget-command'
                );
                process.exit(
                  await runThreadBudgetCommand((context) =>
                    runBudgetGrant(context, {
                      note: argv.note ?? null,
                      target: argv.target ?? '',
                      usd: argv.usd ?? null,
                      weekly: argv.weekly,
                    }),
                  ),
                );
              },
            )
            .command(
              'hook',
              'Hook (PreToolUse every tool, and PostToolBatch): the chain budget’s heads-ups and brake on a running session (home-base-5pvrz.4). Reads the payload on stdin. PostToolBatch: at componentConfig.thread.budget.warnPercent and at 100 % of the chain’s budget, one heads-up per threshold per budget level, recorded in <threads state dir>/budget/notices/. PreToolUse, mode enforce only: denies (exit 2, reason on stderr) every call but thread budget|status|ask, PushNotification, ToolSearch, SubagentHandback and cd, when the chain is not a mayor chain, is at or over its budget, nobody typed in it for quota.attendedGraceMinutes, and its 100 % heads-up is at least 15 minutes old. Anything it cannot measure allows. Mode off: one config read, then exit 0.',
              (y3) => y3,
              async () => {
                const {runThreadBudgetHook} = await import('./budget-brake');
                process.exit(await runThreadBudgetHook());
              },
            )
            .epilogue(BUDGET_STATUS_NARRATIVE),
        async (argv) => {
          process.exit(await runBudgetStatusFromArgv(argv));
        },
      )
      .command(
        'private',
        'Mark this session private: from now on nothing from it is written to the threads repo (~/Dev/threads), which is pushed to GitHub. What it wrote before stays there. Its messages are still kept in the local message log, which is never pushed. Run it when Justin says a session is private. Exit 0 marked (or already) · 1 the mark could not be written · 2 no session id.',
        (yy) =>
          yy
            .option('session', {
              describe:
                'The session to mark (default: CLAUDE_CODE_SESSION_ID). A subagent shares its parent’s id, so a subagent marks its parent.',
              type: 'string' as const,
            })
            .option('check', {
              describe:
                'Print whether the session is private, and why, for the current directory; change nothing',
              type: 'boolean' as const,
            })
            .epilogue(
              'Built for home-base-bj5xm (2026-11-13). A whole repo is made private in the USER config instead: componentConfig.thread.privateRepos in ~/.config/justin-sdk/config.json (`justin-sdk config schema` describes it). The mark is a file in <threads state dir>/private-sessions/, never in a git repo. Every writer into the threads repo checks it: the capture hook, the hourly backfill, `thread report`, `thread start`, `thread done` and `thread answer`.',
            ),
        async (argv) => {
          const {runThreadPrivate} = await import('./privacy');
          process.exit(
            runThreadPrivate({
              check: argv.check === true,
              sessionId: argv.session ?? null,
            }),
          );
        },
      )
      .command(
        'changes <question>',
        'Show the change a question asks Justin about: how much work it is, its commits, its documents and the diff, through your git pager on a terminal and as plain text when piped. Exit 0 shown · 1 a part could not be shown · 2 the id names no one question · 3 the question names no change.',
        (yy) =>
          yy
            .epilogue(
              `The question carries the change since it was filed (thread ask --change, --document, --pr). This shows the two commits it was filed with, never the branch as it is now. When the branch has moved since, it says so first, with how many commits, and prints the command for the newest.

A change whose repo or commits are gone is named with the reason, and no diff is printed for it (exit 1). Words in a question are never read as a change.

It only reads: git diff, log, merge-base and rev-parse in the other repo. Nothing is fetched, checked out or written.`,
            )
            .positional('question', {
              describe:
                'The question: its id (Q131) in any repo, or its bead id',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe:
                'Print one JSON object: question, changes (with commits and diff), documents, pullRequests',
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadChanges} = await import('./changes-command');
          process.exit(
            await runThreadChanges({
              json: argv.json === true,
              target: String(argv.question ?? ''),
            }),
          );
        },
      )
      .command(
        'focus <target>',
        'Bring forward the cmux tab of the newest session of a handoff chain (home-base-9uzxw D-FOCUS), or refuse and say why. Exit 0 focused or dry run · 1 the cmux call failed · 2 usage · 3 refused.',
        (yy) =>
          yy
            .epilogue(
              `Everything is read fresh when it runs, never from a loaded inbox:

  1. Forward along continued-by: labels, one br read per bead.

  2. At the end, any bead labelled continues:<that bead> (a half-written link), by br list -l.

  3. A session whose handoff ran (handed-off label or note line, a successor's failed pickup) with no successor linked is refused. A session whose handoff was refused or deferred, with no successor, is still the live one: it goes on to step 4, and the output adds a note saying its handoff was refused or deferred.

  4. The newest session's pane, from the same live lookup the inbox uses. Only a live pane is focused, with cmux focus-panel --panel <surface> --workspace <workspace>. The cmux-ws: and cmux-surface: labels recorded at session start are never used: they go stale.

Refused (exit 3): a successor that cannot be found or read, two continued-by: labels, two beads that continue one, a loop, a chain longer than the walk limit (CHAIN_WALK_LIMIT in handoff-chain.ts), a head without exactly one sid: label, a pane that is none or unknown. A refusal prints the newest session's resume command, run in its checkout, when one is known, except when its pane is unknown or the lookup failed: then the tab may be live where this process could not see it, so the output says to run the command in a cmux tab or with ! in Claude Code instead. An untracked session (no session bead) is focused only when its pane is live, and the output says its handoff links are not recorded.

--workspace <uuid> also says whether that workspace exists now (present, gone, or unknown when the cmux tree cannot be read), from one read-only cmux tree; the threads dashboard's o asks it of the old workspace of a session whose cmux restore failed.

Nothing but focus-panel is ever sent to cmux, besides that one tree read. Run it with the Claude Code sandbox off: sandboxed, cmux and ps are unreachable, every pane reads unknown, and every focus is refused.

Exit codes: 0 focused (or --dry-run) · 1 the cmux call failed · 2 usage · 3 refused.`,
            )
            .positional('target', {
              describe:
                'A claude session id (uuid), a session bead id, or a chain name (Scorpio): the walk starts at the chain’s first session and focuses its newest',
              type: 'string' as const,
            })
            .option('dry-run', {
              default: false,
              describe:
                'Resolve the chain and the pane, print the cmux focus-panel argv, and run nothing',
              type: 'boolean' as const,
            })
            .option('json', {
              default: false,
              describe:
                'Print one JSON object: kind, exitCode, target, chain, head, argv, reason, resume, notes, workspace (the threads TUI reads it)',
              type: 'boolean' as const,
            })
            .option('workspace', {
              describe:
                'A cmux workspace uuid: also say whether it exists now (JSON field workspace: present, gone or unknown). Read-only',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadFocus} = await import('./focus');
          // home-base-lasun L5: a chain name starts the walk at the chain's
          // first session; focus's own fresh walk finds the newest.
          const {chainTargetOf} = await import('./chain-command');
          const typed = argv.target ?? '';
          const named = chainTargetOf(typed, process.env);
          if (named.kind === 'failed') {
            console.error(`thread focus: ${named.reason}`);
            process.exit(2);
          }
          process.exit(
            await runThreadFocus({
              dryRun: argv['dry-run'] === true,
              json: argv.json === true,
              target: named.kind === 'chain' ? named.root : typed,
              workspace: argv.workspace ?? null,
            }),
          );
        },
      )
      .command(
        // home-base-lasun L3.
        'chain [member]',
        'List one handoff chain’s sessions in order, oldest first: each with its name ([Scorpio-12]), session id, session bead, when it started and was last active, its status, and how it ended (handed off, done, archived or open). Read-only. Exit 0 listed · 2 the chain could not be read (an incomplete chain still prints what was read).',
        (yy) =>
          yy
            .command(
              // home-base-qzftf.44.1 (P2 of home-base-qzftf.44). The two
              // positionals are optional in yargs on purpose: a missing one is
              // bad input, exit 2, which yargs' own usage failure (exit 1)
              // would not give.
              'priority [bead] [priority]',
              'Set, replace or clear a session chain’s priority: the label chain-priority:<0-4> on the chain’s ROOT session bead (its first session, whose id is the chain key `triage items --json` prints). BEAD is the root or any later session bead of the chain; PRIORITY is 0 to 4, or none to clear it. One br write removes any older chain-priority: label and adds the new one. --dry-run does every read and writes nothing; --json prints one object: root, priority, previous, previousReason, written, dryRun, reason. Exit 0 written, nothing to change, or a clean dry run · 1 the bead or its root cannot be found or read, is not a session bead, or br failed · 2 bad input.',
              (py) =>
                py
                  .positional('bead', {
                    describe:
                      'The chain’s root session bead, or any session bead of the chain',
                    type: 'string' as const,
                  })
                  .positional('priority', {
                    describe: '0 to 4, or none to clear the chain’s priority',
                    type: 'string' as const,
                  })
                  .option('dry-run', {
                    default: false,
                    describe: 'Check everything, write nothing',
                    type: 'boolean' as const,
                  })
                  .option('json', {
                    default: false,
                    describe: 'Print one JSON object',
                    type: 'boolean' as const,
                  }),
              async (argv) => {
                const {runThreadChainPriority} = await import(
                  './chain-priority-command'
                );
                process.exit(
                  await runThreadChainPriority({
                    bead: argv.bead ?? null,
                    dryRun: argv['dry-run'] === true,
                    json: argv.json === true,
                    priority: argv.priority ?? null,
                  }),
                );
              },
            )
            .epilogue(
              `MEMBER  a chain name (Scorpio, "Scorpio II", Scorpio_II), any session bead in the chain, or a Claude session id (the first 8 or more characters will do when only one session starts with them). Without it: the current session's chain (CLAUDE_CODE_SESSION_ID).

THE CHAIN  handoff links only: continues: and continued-by: labels on session beads, walked both ways from the member by the one chain walk that thread messages and thread search use. A session the mayor spawned is its own chain.

DATES  Started and Last active are the first and newest dated lines of the session's message log. A session with no log, or no dated line, says unknown and why.

ENDED  handed off (every session but the last, and the last when its handoff ran), done (its session bead is closed), archived (closed and labelled archived), or open.

COST  With --cost, each session also shows what it cost this usage week: its dollars, "nothing this week", or UNKNOWN and why. A summary follows the list: the window (its start and reset in local time, and which file named the reset), the total, one row per model, and how many sessions were counted. The figure is API list price per model (input, output, cache reads and cache writes apart), subagents included, from the start of the current weekly window: the reset read from the statusline's live.json or the hourly samples.jsonl, minus 7 days, never a fixed day. A model with no list price, a request with no timestamp, a session that could not be measured, or an incomplete chain makes the total "at least", with each reason named. A week that cannot be read is UNKNOWN, never $0. It is not the /usage panel's percent.

SINCE A RESET  When this week had a mid-week usage reset, the --cost summary also shows the chain's dollars since it, and when it happened: two readings in a row, in samples.jsonl and the statusline history merged by time, where the weekly percent fell by 10 points or more while the reset ahead stayed the same. The figure counts from the earlier of the two readings. A reset made while the week read under 10 % is not found. When the readings cannot be read, it says so, never "no reset".

ALL TIME  With --all-time (it implies --cost), each session shows its whole-life dollars instead, then the chain's total and one row per model: every request, whatever its date, subagents included, at the same API list price. It reads no week, so it works when the week cannot be read.

PRIORITY  thread chain priority <bead> <0-4|none> sets the chain's own priority (see thread chain priority --help).

EXAMPLES
  thread chain                 this session's chain
  thread chain Scorpio         the mayor chain
  thread chain f7a1dceb        the chain of that session
  thread chain Scorpio --cost  the mayor chain's dollars this week
  thread chain Scorpio --all-time  the mayor chain's dollars across all time`,
            )
            .positional('member', {
              describe:
                'A chain name, a session bead id or a Claude session id; omit for the current session',
              type: 'string' as const,
            })
            .option('json', {
              default: false,
              describe: 'Print the chain, its sessions and any problem as JSON',
              type: 'boolean' as const,
            })
            .option('cost', {
              default: false,
              describe:
                "Also show each session's dollars this usage week and a summary: API list price, subagents included, from the current weekly window's start (see COST)",
              type: 'boolean' as const,
            })
            .option('all-time', {
              default: false,
              describe:
                "Show each session's whole-life dollars and the chain's total across all time instead of this week; implies --cost (see ALL TIME)",
              type: 'boolean' as const,
            }),
        async (argv) => {
          const {runThreadChain} = await import('./chain-command');
          const allTime = argv['all-time'] === true;
          process.exit(
            await runThreadChain({
              allTime,
              cost: argv.cost === true || allTime,
              json: argv.json === true,
              member: argv.member ?? null,
            }),
          );
        },
      )
      .command(
        'done [threadId]',
        'Mark a thread finished: closes it AND its open asks. Omit the id for this session’s thread.',
        (yy) =>
          yy
            .positional('threadId', {
              describe: 'Thread bead id. Omit for this session’s thread.',
              type: 'string' as const,
            })
            .option('latest', {
              default: false,
              describe: 'The most recently reported thread, whatever session',
              type: 'boolean' as const,
            })
            .option('reason', {
              describe:
                'Why it is done (default: "thread closed by Justin"; knob on: written as "done: Justin — <reason>")',
              type: 'string' as const,
            })
            .option('session', {
              describe: 'Look up by this session id instead of the current one',
              type: 'string' as const,
            })
            .option('stop', {
              default: false,
              describe: STOP_OPTION_TEXT,
              type: 'boolean' as const,
            }),
        async (argv) => {
          if (await sessionBeadsOn()) {
            if (argv.latest === true) {
              console.error(
                'thread done --latest: not available with componentConfig.thread.sessionBeads on; name the session bead, or run it from the session',
              );
              process.exit(2);
            }
            const {runSessionClose} = await import('./session-marks');
            process.exit(
              await runSessionClose('done', {
                reason: argv.reason ?? null,
                selector: argv.threadId ?? null,
                sessionId: argv.session ?? null,
                stop: argv.stop === true,
              }),
            );
          }
          if (argv.stop === true) {
            console.error(
              'thread done --stop: only with componentConfig.thread.sessionBeads on; nothing was marked',
            );
            process.exit(2);
          }
          const {runThreadDone} = await import('./done');
          process.exit(
            await runThreadDone({
              latest: argv.latest === true,
              reason: argv.reason ?? null,
              sessionId: argv.session ?? null,
              threadId: argv.threadId ?? null,
            }),
          );
        },
      )
      .command(
        'reopen <threadId>',
        'Reopen a closed thread. Its asks stay closed — the next report can ask again.',
        (yy) =>
          yy
            .positional('threadId', {
              describe: 'Thread bead id',
              type: 'string' as const,
            })
            .option('reason', {
              describe: 'Why it is being reopened',
              type: 'string' as const,
            }),
        async (argv) => {
          const {runThreadReopen} = await import('./done');
          process.exit(
            await runThreadReopen({
              reason: argv.reason ?? null,
              threadId: argv.threadId ?? null,
            }),
          );
        },
      )
      .demandCommand(1, 'Please specify a thread subcommand'),
  command: 'thread',
  // home-base-vzwbj.4.16 G3: the v4 design first; the legacy store second.
  describe:
    'Status reports as beads. With componentConfig.thread.sessionBeads on (status report v4): a session bead in the repo’s own beads on the first prompt, a request bead for each thing Justin asks for, each question for Justin a bead under the session bead, and Part 1 of the report generated by `thread status`. With it off: the legacy thread beads, one per session, in the shared threads store.',
  handler: () => {
    // Subcommands do the work; demandCommand prints help for a bare `thread`.
  },
};

export const usageNowCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .option('json', {
        default: false,
        describe: 'Print {contextTokens, sessionId, transcriptPath, reason}',
        type: 'boolean' as const,
      })
      .option('session', {
        describe: 'Session id (default: $CLAUDE_CODE_SESSION_ID)',
        type: 'string' as const,
      })
      .option('transcript', {
        describe: 'Read this transcript directly instead of finding one',
        type: 'string' as const,
      }),
  command: 'usage-now',
  describe:
    'Print how many tokens of CONTEXT this session has used right now (not subscription quota). UNKNOWN + exit 1 when it cannot be measured — never 0.',
  handler: async (argv) => {
    const {runUsageNow} = await import('./usage-now');
    process.exit(
      runUsageNow({
        json: argv.json === true,
        sessionId: (argv.session as string | undefined) ?? null,
        transcriptPath: (argv.transcript as string | undefined) ?? null,
      }),
    );
  },
};
