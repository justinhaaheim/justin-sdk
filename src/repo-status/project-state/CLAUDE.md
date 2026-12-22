# What `repo-status status` prints before the ledger

`repo-status status` answers "what do I need to know about this repo before I start work in it": READ FIRST, main against origin, sessions, questions and beads, the device, pull requests, worktrees, branches, then the branch ledger (epic `home-base-5igc3.116`, decisions M1 to M12; the sections' own decisions, D1 to D12 and V1 to V8, are on `home-base-5igc3.113`). `repo-status status --help` says how to use it. The folder is named after the home-base tool it was; that name now only points here (`src/project-state/` in home-base).

## The files

- `full-status.ts` is the command: it calls `gather`, prints the text or the JSON, then the ledger through the printer `repo-status.ts` hands it.
- `gather.ts` runs everything for one or more repos. `part.ts` is one part in a child process. `collect.ts` holds the git sections, `collect-sessions.ts`, `sessions.ts` and `beads.ts` the session and bead half, `sources.ts` what they read, `device.ts` the device, `read-first.ts`, `coverage.ts` (READ FIRST's closing lines) and `render.ts` the output.

## Rules

- **`repo-status.ts` must not import anything here statically.** The CLI loads it on every command, and this folder reaches zod.
- **This folder is published to a public repo (M12).** Fixtures, test strings, help examples and comments hold invented data only.
- **A flag whose default matters beside another argument gets no yargs `default`**: a default lands in `argv` like a typed flag, so `status <repo> --repo .` could not be told from `status <repo>` and `--repo` was ignored in silence ([NC-repo-twice]).
- **The one write is the fetch** (`fetch.ts`), refused unless origin's refspec is the single default. It is skipped, and the output says so, on `--no-fetch` and when the caller set `GIT_OPTIONAL_LOCKS=0`: the project-forensics investigation sets it and must write nothing. `runStatus` copies the environment before anything sets that variable, and `gather` then sets it for every git call; reading it later would skip every fetch, silently ([NC-caller-locks], [NC-own-locks], [NC-prompt-env]).
- **A failed fetch rewrites FETCH_HEAD** (measured 2026-12-21, git 2.54.0), so `fetch.ts` puts it back; otherwise every later reader calls the failure a fresh fetch.
- **The ledger is built by its own `buildReport` call, with today's options.** The sections need every branch at any age; the ledger filters before it measures, and its overlaps, counts and submodule audit are about the branches left. `--ledger-only` never loads this folder's readers, and `plan-experimental` and `apply-experimental` never reach it (M4).
- **Failure is never empty.** Every section is `checked`, `couldNotCheck` (reason and command) or `notApplicable`. A part whose child process fails is could not check.
- **"Nothing else there matches" is printed only when `coverage.ts`'s `unknown` is empty.** A new way to miss a match (a source, a read that can fail, something never compared) needs an entry there, its own test and its own control. The claim covers branches, open PRs and uncommitted paths, never beads or sessions: an open bead that matches and is not in progress is in the full output only.
- **Compose, never recompute.** Branches, dispositions, PRs and checkouts come from repo-status's own readers. Only how a local branch compares with its copy on origin is measured here (`originCopy`).
- **Two sources are home-base's programs** (`threads --json`, `triage live --json`), run as commands and never imported. `home-base.ts` looks in the checkout the SDK runs from, then in `~/Dev/home-base`; with neither, those parts say so. An SDK installed in another repo is tested from a real copy (`home-base.test.ts`).
- **A live state this code does not know is shown as itself**, never as idle or closed: home-base can add one before a repo updates its SDK. `triage live` answers `waking`, `paused` and `asking` only to a caller that names them (`STATES_UNDERSTOOD`); an asking session is shown as waiting on you with its pop-up's question, never as waiting on background work (home-base-5igc3.123.1, `[NC-live-asking]`).
- **The sources disagree often** (a live process that triage calls closed; stored activity against the transcript's). The output prints each disagreement and never picks one; READ FIRST heads such a session with every source on one line (`runningClaims`).
- **Holders are looked up only when the repo's br pin, the br that runs there and home-base's br are one version** (`decideBrGate`): br run on another version's database migrates it (`home-base-owau7`).
- **`--read-first-only` is the first command an agent runs, so it stays short**: 5 items of each long kind, 8 files of each item, every cut counted. A could not check is never cut. Everything else prints all of it.

## Facts that cost time to learn

- **What runs at the same time, and why.** The git reads are synchronous, so parts run in child processes, at most 5 at once. home-base (305 checkouts, 2026-12-21): the two old commands took 104.5 s one after the other, this one 32 s; the ledger alone is 31 s of that. Checkouts cost about 150 ms each, so more than 40 are read in 3 slices.
- **`--from-prompt` kills the child's whole process group at its budget**, because the child has parts of its own. Off by default: `~/.config/project-state/config.json` `{"everyMayorMessage": true}`, read first by the SDK's `prompt-context hook`, which runs the command `componentConfig["prompt-context"]` names (home-base only). The path keeps the old name, so a switch already set stays set.
- **Inside the Claude Code sandbox** the live-process read, the fetch, gh and devicectl fail and say so. A live-process read that does not list the session running it is treated as failed (`checkLiveRead`): sandboxed ps returns a short list with no error.
- **Device** (`device.ts`): eas gives a build's runtime as `runtime.version` and leaves `runtimeVersion` null; a locked device fails with CoreDeviceError 10003 inside 12040, which is could not check, never "not installed". An installed app is joined to its EAS build by bundle version equal to `appBuildVersion`. Which device is Justin's has no source, so every paired one is listed. An app without eas.json is known by an Xcode project at the TOP level (React Native keeps its own under `ios/`) or a `ship:*` script: the scripts are named and never run, and with none it says it could not tell. Its devices are not looked at, which the device section says and READ FIRST does not (`DEVICES_NOT_LOOKED_AT`). A repo with eas.json never gets the `native` key.
- **What a session touches** is the footprint of every checkout its transcript recorded a `cwd` in, not only the last.

## Tests

`bun run test:repo-status`, in home-base, runs this folder, `tests/repo-status*`, the hook's tests and the retired name's. `sections.test.ts` is what the sections hold, `status.test.ts` the rules of the command. `runRepoStatus` (`fixtures.ts`) sets two stand-in variables, `PROJECT_STATE_SOURCES_FIXTURE` and `PROJECT_STATE_DEVICE_FIXTURE`, so no test reads this Mac's sessions or devices; either one set puts `FIXTURE DATA` on the first line. `bun run test:repo-status:controls` breaks one thing per [NC-…] test and expects that test to fail: it rewrites source files while it runs, so run nothing else in the checkout until it exits.

Not built: reading the checkouts of a large repo faster than one git call each (`home-base-5igc3.113.9`), and an `--about` taken from the prompt in `--from-prompt`.
