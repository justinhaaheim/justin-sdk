/**
 * What `repo-status --help=summary` prints, and so what a new session reads
 * about this tool (home-base-5igc3.115 D1). Plain sentences, at most
 * SUMMARY_MAX_CHARS (tool-summaries.ts), because a phone reads the hook's copy
 * aloud (D8).
 *
 * In its own module, without imports, so cli.ts can print it without loading
 * the ledger's code.
 */
export const REPO_STATUS_SUMMARY = `
repo-status tells you what to know about a repo before you start work in it: who is working there now, the unmerged branches and the files they touch, the open questions, and how main compares with origin. It works for any repo in ~/Dev. Use it to learn whether unmerged work touches a file, before you call a branch merged or stale, and instead of writing your own git loop.
Start with: bun run justin-sdk repo-status status <repo> --read-first-only --about <file or word>
Run it with the sandbox off. Leave out --read-first-only to see everything.
`.trim();
