# Records: answers and things he should know

This repo has light records on (`componentConfig.thread.records`). Justin asked for them on 2026-11-28: "it makes sense to me that we re-promote answers and FYI items as real records so they can be tracked." Each record is one bead in his triage inbox, open until he archives it.

## What to file

- **Each answer you give him:** run `bun run justin-sdk thread reply '<his question, in his words>' --answer '<the answer>'`. The answer is free text, with no required parts.

- **Each thing he should know:** run `bun run justin-sdk thread fyi '<one line>'`. Add `--context '<detail>'` only when one line is not enough.

- Wrap every value in single quotes, never double quotes: inside double quotes the shell runs backticked text as a command and expands `$`. Write an apostrophe as `'\''`, for example `'it isn'\''t done'`.

- File them as well as writing them in your message, never instead of it. Part 2 of the status report stays free prose, as status-report-format.md says.

- Both link to the request you are working on by themselves; pass `--to <request id>` when more than one request is in progress.

## Answer-only turns

status-report-format.md says a turn where you only answered a question "needs nothing but the answer". Here that turn also files the answer with `thread reply`. That is the one addition: no request, no status report, and no commit for the record alone (the next commit of `.beads/issues.jsonl` carries it).

## What a record is not

- Not a question: it never blocks, has no default and no timer. Ask with `thread ask`.

- Not a request: it tracks no work. File work with `thread request` or a bead.

Subagents never run `thread fyi` or `thread reply`, like every `thread` command: report to the session that dispatched you.
