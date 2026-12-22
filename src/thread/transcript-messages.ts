/**
 * ONE definition of "what did this session say" (home-base-k0b8n K1).
 *
 * Every consumer that wants a session's messages — `thread report`, `thread
 * start`, and the backfill (k0b8n.3) — reads them through
 * `extractTranscriptMessages`. Before this module there were two half-copies of
 * "substantive user message" drifting apart; the whole point of putting it here
 * is that the noise list, the definition of substantive, and the assistant-tail
 * walk-back exist exactly once.
 *
 * RULE 7 THROUGHOUT. Every field is `T | null`, and a null always arrives with a
 * named entry in `failures`. "This transcript has no assistant message" and "I
 * could not read the transcript" are different facts and are never the same
 * value. In particular an unreadable file is a THROWN error, not an all-null
 * result — a result that looks measured but is not would be the reassuring
 * direction (rule 7.1).
 *
 * ONE FORWARD STREAMING PASS. The file is read in 1 MiB chunks and split on
 * newlines; it is never read whole into a string and never `JSON.parse`d as a
 * document. Real transcripts reach 44 MB (measured 2026-09-19 on this machine),
 * which is a 44 MB string plus a 44 MB parse tree if you do it the easy way. The
 * reader is SYNCHRONOUS on purpose: `collectThreadFacts`, `runStopCheck` and the
 * report path are all synchronous, and making this async would ripple an `await`
 * through every one of them for no measured gain.
 */

import {closeSync, openSync, readSync, statSync} from 'fs';
import {basename, dirname} from 'path';

/** Read this many bytes per `readSync`. */
const CHUNK_BYTES = 1024 * 1024;

export interface TranscriptMessages {
  /**
   * The working directory of the LAST record that carries one.
   *
   * The last, not the first: a session that moves into a worktree keeps
   * reporting the new directory, and where the work ENDED is what a human wants
   * to `cd` to. `firstCwd` is kept alongside because the two disagree often
   * enough to matter for `resumeCommand` — see `buildResumeCommand`.
   */
  cwd: string | null;
  /** `cli`, `remote`, … as the first record that carries one records it. */
  entrypoint: string | null;
  /** One line per field that could not be measured. Never silently empty. */
  failures: string[];
  /** The working directory of the FIRST record that carries one. */
  firstCwd: string | null;
  /**
   * The first record's timestamp, of any record type — when the session
   * began. (`lastTimestamp` counts conversation records only.)
   */
  firstTimestamp: string | null;
  /** Justin's first real message, verbatim and UNCAPPED. */
  firstUserMessage: string | null;
  firstUserMessageAt: string | null;
  /** The branch of the last record that carries one. */
  gitBranch: string | null;
  /** The last assistant text, verbatim and UNCAPPED (K3). */
  lastAssistantMessage: string | null;
  lastAssistantMessageAt: string | null;
  /**
   * The timestamp of the last non-sidechain record of ANY type: when the
   * transcript was last written to, a message or not (home-base-5igc3.113.10
   * F4). Never activity: the inbox shows it only beside `lastTimestamp`, as
   * "transcript touched", when it is more than a day later (opening an old
   * session writes hook and bookkeeping records into it, measured 2026-10-15).
   */
  lastRecordAnyAt: string | null;
  /**
   * When the session was last active: the timestamp of its LAST CONVERSATION
   * RECORD, a non-sidechain user or assistant record (`activityTimestamp`);
   * null when no such record carries one. Not the last record of any kind:
   * system and hook records are written into an idle session (a mod's reload
   * notice, an `away_summary`, `turn_duration`), and one mod reload on
   * 2026-12-13 became "last active" for 47 idle transcripts that way
   * (home-base-5igc3.113.3).
   *
   * NEVER the file's mtime: resuming a session in cmux touches the file without
   * adding a record, so mtime reports activity that did not happen.
   */
  lastTimestamp: string | null;
  /** Justin's last real message, verbatim and UNCAPPED. */
  lastUserMessage: string | null;
  lastUserMessageAt: string | null;
  /** The model on the last assistant record that names one. */
  model: string | null;
  /** `cd '<dir>' && claude --resume <id>`, or null when it cannot be built. */
  resumeCommand: string | null;
  /** Which directory `resumeCommand` cds to, and why. */
  resumeCwd: string | null;
  resumeCwdSource: 'firstCwd' | 'lastCwd' | null;
  /** The session id the transcript records, not the one in its filename. */
  sessionId: string | null;
  transcriptPath: string;
}

interface TranscriptRecord {
  /** `type: "attachment"` records only; see `queuedPromptText`. */
  attachment?: {
    commandMode?: unknown;
    prompt?: unknown;
    timestamp?: unknown;
    type?: unknown;
  };
  cwd?: unknown;
  entrypoint?: unknown;
  gitBranch?: unknown;
  isCompactSummary?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  message?: {content?: unknown; model?: unknown; role?: unknown};
  sessionId?: unknown;
  /** `type: "system"` records only; see `isStopMarker`. */
  subtype?: unknown;
  timestamp?: unknown;
  toolUseResult?: unknown;
  type?: unknown;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * The time a record dates the session's ACTIVITY, or null when it dates none:
 * the ONE rule for "last active" (home-base-5igc3.113 D8, .113.3). The
 * `lastTimestamp` of `extractTranscriptMessages` and `extractTranscriptTurns`
 * and the tail walk of `readLastRecordTimestamp` all call it.
 *
 * A record counts only when it is a CONVERSATION record, `type: "user"` (a
 * typed message, a tool result, a task notification) or `type: "assistant"`,
 * carries a timestamp, and is not a sidechain record. A subagent transcript is
 * ALL sidechain records (pkg CLAUDE.md), so its reader passes `sidechain:
 * true` (home-base-vzwbj.4.9 F6); a main transcript's readers skip them.
 *
 * Every other record can be written while nobody is working. Hook and system
 * records are written AT the yield (`stop_hook_summary`, `turn_duration`,
 * hook attachments), which kept a just-stopped session "working" for three
 * minutes (home-base-vzwbj.4.9 P5). An `away_summary` follows minutes later.
 * And a reloaded mod writes a `system`/`informational` notice into EVERY open
 * session that loaded it: the compact-handoff change merged at 02:35 PST on
 * 2026-12-13 (950ad081) became "last active" for 47 transcripts in 9 repos
 * that had been idle for days.
 */
function activityTimestamp(
  record: TranscriptRecord,
  options: {sidechain?: boolean} = {},
): string | null {
  if (record.isSidechain === true && options.sidechain !== true) return null;
  if (record.type !== 'user' && record.type !== 'assistant') return null;
  return asString(record.timestamp);
}

// ---------------------------------------------------------------------------
// Harness noise (K2)
// ---------------------------------------------------------------------------

/**
 * Blocks Claude Code injects INTO a user turn, removed WHOLE — tags and
 * contents. None of it is something Justin typed.
 *
 * MEASURED 2026-09-19 across 43 transcripts from 8 repos (home-base,
 * audio-journal-1, health-logger-rn, browser-automation-central, nature-sounds,
 * life, prompts, version-manager; 70,717 records). Every entry below was seen in
 * that corpus except `user-prompt-submit-hook`, which predates this list and is
 * kept.
 *
 * `[^>]*` after each tag name is load-bearing: `cross-session-message` and
 * `agent-message` carry attributes (`from="uds:/tmp/cc-socks/43142.sock"`), and
 * a pattern anchored on `<tag>` matches neither.
 *
 * `bash-input` is here deliberately even though Justin's fingers typed it. The
 * harness files those records behind a `<local-command-caveat>` that reads "DO
 * NOT respond to these messages or otherwise consider them in your response" —
 * the harness's own declaration that they are not messages to Claude. Reporting
 * `bun run signal-backup:doctor` back as "what you asked me to do" would be a
 * quote of something he never said to Claude.
 */
const NOISE_BLOCKS: RegExp[] = [
  /<system-reminder[^>]*>[\s\S]*?<\/system-reminder\s*>/g,
  /<task-notification[^>]*>[\s\S]*?<\/task-notification\s*>/g,
  /<bash-notification[^>]*>[\s\S]*?<\/bash-notification\s*>/g,
  /<local-command-stdout[^>]*>[\s\S]*?<\/local-command-stdout\s*>/g,
  /<local-command-caveat[^>]*>[\s\S]*?<\/local-command-caveat\s*>/g,
  /<bash-input[^>]*>[\s\S]*?<\/bash-input\s*>/g,
  /<bash-stdout[^>]*>[\s\S]*?<\/bash-stdout\s*>/g,
  /<bash-stderr[^>]*>[\s\S]*?<\/bash-stderr\s*>/g,
  /<cross-session-message[^>]*>[\s\S]*?<\/cross-session-message\s*>/g,
  /<agent-message[^>]*>[\s\S]*?<\/agent-message\s*>/g,
  /<ide_opened_file[^>]*>[\s\S]*?<\/ide_opened_file\s*>/g,
  /<ide_selection[^>]*>[\s\S]*?<\/ide_selection\s*>/g,
  /<user-prompt-submit-hook[^>]*>[\s\S]*?<\/user-prompt-submit-hook\s*>/g,
  /<command-message[^>]*>[\s\S]*?<\/command-message\s*>/g,
  /<command-name[^>]*>[\s\S]*?<\/command-name\s*>/g,
  /<command-args[^>]*>[\s\S]*?<\/command-args\s*>/g,
];

/**
 * An UNCLOSED injected block running to the end of the text. A system-reminder
 * is sometimes the last thing in a record with its closing tag in the next one;
 * without this the whole reminder reads as Justin's message.
 */
const TRAILING_OPEN_BLOCK =
  /<(system-reminder|task-notification|bash-notification|local-command-caveat)[^>]*>[\s\S]*$/;

/**
 * Harness text that sits OUTSIDE any tag (K2).
 *
 * Each one is a fixed string the harness writes, not a shape Justin's prose
 * could wander into — that is the bar for adding one, because over-stripping
 * silently eats his words and nothing downstream can tell. Measured counts from
 * the same 8-repo corpus are in the comments.
 *
 * `[Image #1]` is deliberately NOT here: it marks where in his own sentence he
 * attached something, so it is part of the message's structure. The two
 * `[Image: …]` forms below are pure harness annotation and often the ENTIRE
 * record.
 */
const NOISE_PREAMBLES: RegExp[] = [
  /\[Request interrupted by user[^\]\n]*\]/g, // 64 + 36
  /\[Image: (?:original|source:)[^\]\n]*\]/g, // ~100
  /\[SYSTEM NOTIFICATION - NOT USER INPUT\][^\n]*/g, // attachment records
  /\[Cross-session [^\]\n]*\]/g,
  /\[Subagent hand-back\]/g,
  /^Another Claude session sent a message:[ \t]*$/gm,
];

/** `<pasted_content id="b473">` … `</pasted_content id="b473">` (note the attr). */
const PASTED_CONTENT_TAGS = /<\/?pasted_content\b[^>]*>/g;

/** `<command-name>/x</command-name>` … `<command-args>y</command-args>`. */
const COMMAND_NAME = /<command-name[^>]*>([\s\S]*?)<\/command-name\s*>/;
const COMMAND_ARGS = /<command-args[^>]*>([\s\S]*?)<\/command-args\s*>/;

/**
 * Render a slash-command envelope as Justin would have typed it, or '' (K2).
 *
 * `/conductor <a whole dispatch brief>` is the most important first message
 * there is, and the envelope is the only place it exists — so the ARGS are his
 * words and the wrapper is not. A command with EMPTY args renders as nothing,
 * which is what makes K2's other sentence true: "a session whose first record is
 * a bare /command shows the next real message". `/copy` on its own tells a
 * reader nothing about the session.
 */
function renderSlashCommand(text: string): string {
  const name = COMMAND_NAME.exec(text)?.[1]?.trim() ?? '';
  const args = COMMAND_ARGS.exec(text)?.[1]?.trim() ?? '';
  if (name === '' || args === '') return '';
  return `${name} ${args}`;
}

/**
 * Strip everything Claude Code injected, leaving only what Justin wrote.
 *
 * Returns '' when nothing of his remains — which is how the callers tell a
 * message from a notification, so '' is a MEANINGFUL value here, not a failure.
 */
export function stripHarnessNoise(text: string): string {
  // Before the wrapper tags are removed, because it reads them.
  const command = renderSlashCommand(text);
  let out = text;
  for (const pattern of NOISE_BLOCKS) out = out.replace(pattern, '');
  out = out.replace(TRAILING_OPEN_BLOCK, '');
  // Tags out, inner text KEPT: a pasted block is Justin's words (Justin, via
  // the k0b8n brief). This is the one tag pair that is unwrapped rather than
  // deleted.
  out = out.replace(PASTED_CONTENT_TAGS, '');
  for (const pattern of NOISE_PREAMBLES) out = out.replace(pattern, '');
  out = out.trim();
  if (command === '') return out;
  return out === '' ? command : `${command}\n${out}`;
}

// ---------------------------------------------------------------------------
// What counts as a message
// ---------------------------------------------------------------------------

/**
 * What remains of a user-side content value once the harness noise is gone, or
 * null. The ONE place a string-or-block-array becomes Justin's words, shared by
 * a user record (`substantiveUserText`) and a queued prompt
 * (`queuedPromptText`), so the two can never disagree on what "substantive"
 * means (K1).
 */
function humanText(content: unknown): string | null {
  let raw: string;
  if (typeof content === 'string') {
    raw = content;
  } else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (block == null || typeof block !== 'object') continue;
      const typed = block as {text?: unknown; type?: unknown};
      if (typed.type === 'tool_result') return null;
      if (typed.type !== 'text') continue;
      if (typeof typed.text === 'string') parts.push(typed.text);
    }
    if (parts.length === 0) return null;
    raw = parts.join('\n');
  } else {
    return null;
  }
  const stripped = stripHarnessNoise(raw);
  return stripped === '' ? null : stripped;
}

/**
 * The human-authored text of one user record, or null when it has none (K2).
 *
 * `tool_result` blocks are tool output wearing a user record's clothes and are
 * the bulk of the `type: "user"` records in any real transcript. A record
 * carrying `toolUseResult`, or any `tool_result` block, is skipped outright.
 * Other non-text blocks (images, most often) are IGNORED rather than
 * disqualifying: Justin routinely pastes a screenshot with a sentence attached,
 * and the old rule threw that sentence away.
 *
 * `isMeta` marks Claude Code's own injections — the session preamble, the skill
 * text a slash command expands to, cross-session envelopes.
 *
 * `isCompactSummary` marks the "This session is being continued from a previous
 * conversation…" summary Claude Code writes when it compacts context. It is a
 * `type: "user"` record Claude wrote, and without this check it became "your
 * last message" for every session that compacted after Justin's last prompt
 * (found 2026-09-25 by `forensics repo`, home-base-lj3x9: nature-sounds session
 * 50f1491b reported a 14,000-character summary as his last message).
 */
export function substantiveUserText(record: TranscriptRecord): string | null {
  if (record.type !== 'user') return null;
  if (record.isMeta === true) return null;
  if (record.isCompactSummary === true) return null;
  if (record.isSidechain === true) return null;
  if (record.toolUseResult != null) return null;
  return humanText(record.message?.content);
}

/**
 * The human text of a message Justin sent WHILE Claude was working, or null
 * (home-base-k0b8n.18 D-18B).
 *
 * Claude Code does not write such a message as a `type: "user"` record. It
 * writes `{type: "attachment", attachment: {type: "queued_command",
 * commandMode, prompt, timestamp, …}}` at the point it injects the message
 * into the running turn, so a reader of user records alone never sees it.
 * MEASURED 2026-09-25 over 1,771 local transcripts: 964 queued_command
 * attachments; 693 have commandMode `task-notification` (a finished
 * background task — noise, like the `<task-notification>` block K2 strips) and
 * 271 `prompt`. Of the 271, 228 are Justin's words; the other 43 are peers:
 * 28 `<agent-message …>` subagent hand-backs and 15
 * `<cross-session-message …>` envelopes, which `stripHarnessNoise` already
 * reduces to '' (0 leaked). Every `prompt` seen was a string; a block array is
 * handled the same way a user record's is. None of the 228 also appears as a
 * user record, so counting both cannot double a message.
 */
export function queuedPromptText(record: TranscriptRecord): string | null {
  if (record.type !== 'attachment') return null;
  if (record.isSidechain === true) return null;
  const attachment = record.attachment;
  if (attachment?.type !== 'queued_command') return null;
  if (attachment.commandMode !== 'prompt') return null;
  return humanText(attachment.prompt);
}

/**
 * When a queued prompt was sent: its own timestamp, which is the moment Justin
 * pressed Enter (the live UserPromptSubmit hook fires ~90 ms later, measured on
 * session 3078e057). Transcripts older than ~v2.1.170 carry none, and there
 * the record's timestamp is the only one there is. Where both exist they were
 * equal in every case measured.
 */
export function queuedPromptTimestamp(record: TranscriptRecord): string | null {
  return asString(record.attachment?.timestamp) ?? asString(record.timestamp);
}

/**
 * Is this record one of Claude Code's two marks that a turn ENDED — a Stop
 * (home-base-k0b8n.18 D-18A)?
 *
 * MEASURED 2026-09-25 over 1,771 local transcripts, 4,004 Stops. Neither mark
 * is on every Stop, so either one counts:
 *  - `stop_hook_summary` is written when the Stop hooks run. 1,301 Stops have
 *    only turn_duration: most in 214 sessions with no summary at all (the
 *    newest from 2026-08), and 247 in sessions that otherwise have one — the
 *    ones inspected are turns that ENDED IN AN ERROR (API 529, session limit),
 *    where the hooks do not run.
 *  - `turn_duration` is missing from 317 Stops. The one inspected is a Stop
 *    hook refusing the yield (stop-check's block: `hookErrors` set, and the
 *    turn went on).
 *  - 2,386 Stops carry both, the summary first, at most 1.6 s apart. They are
 *    ONE Stop: the second mark finds nothing new since the first emitted the
 *    yield, so it emits nothing.
 * A session with NEITHER mark (1,163 files, 755 of them `claude -p`) has only
 * the before-the-next-message and end-of-file rules, which is the old model.
 */
function isStopMarker(record: TranscriptRecord): boolean {
  return (
    record.type === 'system' &&
    (record.subtype === 'stop_hook_summary' ||
      record.subtype === 'turn_duration')
  );
}

/**
 * The text of one assistant record, or null when it carries none (K3).
 *
 * `thinking` and `tool_use` blocks are dropped; the surviving text blocks are
 * joined with a blank line. A record whose only block is a `tool_use` — the tail
 * of a session that died mid-tool, and of every `advisor` exchange — returns
 * null, which is what makes the caller walk back to the previous record instead
 * of storing an empty "last response".
 */
export function assistantText(record: TranscriptRecord): string | null {
  if (record.type !== 'assistant') return null;
  if (record.isSidechain === true) return null;
  const content = record.message?.content;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content) {
    if (block == null || typeof block !== 'object') continue;
    const typed = block as {text?: unknown; type?: unknown};
    if (typed.type !== 'text') continue;
    if (typeof typed.text !== 'string') continue;
    const trimmed = typed.text.trim();
    if (trimmed !== '') parts.push(trimmed);
  }
  return parts.length === 0 ? null : parts.join('\n\n');
}

// ---------------------------------------------------------------------------
// The resume command (K4)
// ---------------------------------------------------------------------------

/**
 * Claude Code's project-directory slug: every non-alphanumeric byte becomes `-`.
 *
 * MEASURED 2026-09-19 over all 1,896 transcripts on this machine that carry a
 * cwd. `/`, `.`, `_` and space all collapse to `-`, which makes the slug
 * LOSSY AND NOT INVERTIBLE: `/Users/jhaa/Dev/beads_rust` and a hypothetical
 * `beads-rust` produce the same directory name. That is why the project
 * directory is never used as a SOURCE for the cwd — only as the target a
 * candidate cwd is checked against.
 */
export function projectDirSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/** POSIX single-quoting, so a directory with a quote or a space still works. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface ResumeCommand {
  command: string | null;
  cwd: string | null;
  /** Null when no candidate directory could be confirmed. */
  failure: string | null;
  source: 'firstCwd' | 'lastCwd' | null;
}

/**
 * `cd '<dir>' && claude --resume <id>` (K4).
 *
 * WHICH directory, and why it is not simply the last cwd. Claude Code files a
 * transcript under a slug of a working directory, and `claude --continue` is
 * documented as "the most recent conversation IN THE CURRENT DIRECTORY" — the
 * session store is keyed by directory. So the command has to land in the
 * directory whose slug IS the one holding this transcript, or the picker looks
 * in the wrong bucket.
 *
 * MEASURED 2026-09-19, 1,896 transcripts: the last record's cwd slugs to the
 * transcript's own directory 1,824 times (96.2%). Of the 72 that do not, the
 * FIRST record's cwd rescues 56 — those are sessions that started in a repo and
 * later `cd`'d into a worktree or a subpackage WITHOUT the transcript following.
 * (The file does sometimes follow; this session's own did. Both happen.) The
 * remaining 16 match neither and get a named failure rather than a command that
 * would quietly fail to find anything.
 *
 * ⚠️ NOT VERIFIED: that `claude --resume <id>` (as opposed to `--continue`)
 * restricts itself to the current directory's sessions. Running it would start a
 * real session, so this is reasoned from the on-disk layout and `--continue`'s
 * documented wording. The rule above is the SAFE side of that uncertainty — a
 * command that cds to the transcript's own bucket is right either way.
 */
export function buildResumeCommand(input: {
  firstCwd: string | null;
  lastCwd: string | null;
  sessionId: string | null;
  transcriptPath: string;
}): ResumeCommand {
  const {firstCwd, lastCwd, sessionId, transcriptPath} = input;
  if (sessionId == null) {
    return {
      command: null,
      cwd: null,
      failure: 'resumeCommand: no session id in the transcript',
      source: null,
    };
  }
  const projectDir = basename(dirname(transcriptPath));
  let cwd: string | null = null;
  let source: 'firstCwd' | 'lastCwd' | null = null;
  if (lastCwd != null && projectDirSlug(lastCwd) === projectDir) {
    cwd = lastCwd;
    source = 'lastCwd';
  } else if (firstCwd != null && projectDirSlug(firstCwd) === projectDir) {
    cwd = firstCwd;
    source = 'firstCwd';
  }
  if (cwd == null) {
    const fallback = lastCwd ?? firstCwd;
    if (fallback == null) {
      return {
        command: null,
        cwd: null,
        failure: `resumeCommand: no record in ${transcriptPath} carries a cwd`,
        source: null,
      };
    }
    return {
      command: `cd ${shellQuote(fallback)} && claude --resume ${sessionId}`,
      cwd: fallback,
      failure: `resumeCommand: neither cwd slugs to the transcript's project directory ${projectDir} — the resume may not find this session`,
      source: lastCwd != null ? 'lastCwd' : 'firstCwd',
    };
  }
  return {
    command: `cd ${shellQuote(cwd)} && claude --resume ${sessionId}`,
    cwd,
    failure: null,
    source,
  };
}

// ---------------------------------------------------------------------------
// The streaming read
// ---------------------------------------------------------------------------

/**
 * Call `onLine` once per newline-terminated line, streaming.
 *
 * Leftover BYTES are carried across chunk boundaries rather than characters:
 * 0x0A never appears inside a UTF-8 multi-byte sequence, but decoding a chunk
 * that ends mid-sequence would corrupt it. Throws on an unreadable file — a
 * caller must not be able to mistake "could not open" for "no records".
 */
export function forEachTranscriptLine(
  path: string,
  onLine: (line: string, index: number) => void,
): void {
  const fd = openSync(path, 'r');
  try {
    const chunk = Buffer.alloc(CHUNK_BYTES);
    let remainder = Buffer.alloc(0);
    let index = 0;
    for (;;) {
      const bytes = readSync(fd, chunk, 0, CHUNK_BYTES, null);
      if (bytes === 0) break;
      const data =
        remainder.length === 0
          ? chunk.subarray(0, bytes)
          : Buffer.concat([remainder, chunk.subarray(0, bytes)]);
      let start = 0;
      for (;;) {
        const newline = data.indexOf(0x0a, start);
        if (newline === -1) break;
        onLine(data.toString('utf8', start, newline), index);
        index += 1;
        start = newline + 1;
      }
      // A COPY: `chunk` is reused by the next read, so a subarray of it would
      // be overwritten under us.
      remainder = Buffer.from(data.subarray(start));
    }
    if (remainder.length > 0) onLine(remainder.toString('utf8'), index);
  } finally {
    closeSync(fd);
  }
}

/**
 * `forEachTranscriptLine` over bytes already in memory: the same lines (cut at
 * 0x0A, each decoded on its own; a last line with no newline still counts).
 */
export function forEachBytesLine(
  bytes: Buffer,
  onLine: (line: string, index: number) => void,
): void {
  let start = 0;
  let index = 0;
  for (;;) {
    const newline = bytes.indexOf(0x0a, start);
    if (newline === -1) break;
    onLine(bytes.toString('utf8', start, newline), index);
    index += 1;
    start = newline + 1;
  }
  if (start < bytes.length) onLine(bytes.toString('utf8', start), index);
}

// ---------------------------------------------------------------------------
// The extractor
// ---------------------------------------------------------------------------

/**
 * `extractTranscriptMessages`' state between lines (home-base-9uzxw.16), kept
 * by the transcript cache so a grown transcript is folded from its new lines.
 * `result` holds every field before `finishMessagesFold` (no failures, no
 * resume command yet); the counters decide which bad lines are failures.
 */
export interface MessagesFold {
  /** Index of the last line seen; -1 before the first. */
  lastIndex: number;
  /** Index of the last line that was not valid JSON; -1 when none. */
  lastMalformedIndex: number;
  malformed: number;
  result: TranscriptMessages;
}

export function newMessagesFold(transcriptPath: string): MessagesFold {
  return {
    lastIndex: -1,
    lastMalformedIndex: -1,
    malformed: 0,
    result: {
      cwd: null,
      entrypoint: null,
      failures: [],
      firstCwd: null,
      firstTimestamp: null,
      firstUserMessage: null,
      firstUserMessageAt: null,
      gitBranch: null,
      lastAssistantMessage: null,
      lastAssistantMessageAt: null,
      lastRecordAnyAt: null,
      lastTimestamp: null,
      lastUserMessage: null,
      lastUserMessageAt: null,
      model: null,
      resumeCommand: null,
      resumeCwd: null,
      resumeCwdSource: null,
      sessionId: null,
      transcriptPath,
    },
  };
}

/** One line (the `index`-th of the file) into `fold`: `extractTranscriptMessages`' loop body. */
export function messagesFoldLine(
  fold: MessagesFold,
  line: string,
  index: number,
): void {
  const {result} = fold;
  fold.lastIndex = index;
  if (line.trim() === '') return;
  let record: TranscriptRecord;
  try {
    record = JSON.parse(line) as TranscriptRecord;
  } catch {
    fold.malformed += 1;
    fold.lastMalformedIndex = index;
    return;
  }

  // Session-level facts come from ANY record type, sidechains excluded: a
  // subagent's records carry the parent's session id but its own nothing else.
  if (record.isSidechain === true) return;

  const timestamp = asString(record.timestamp);
  if (timestamp != null) result.firstTimestamp ??= timestamp;
  // F4 (home-base-5igc3.113.10): the last record of any type, kept apart.
  if (timestamp != null) result.lastRecordAnyAt = timestamp;
  // D8 (home-base-5igc3.113): only a conversation record dates activity.
  result.lastTimestamp = activityTimestamp(record) ?? result.lastTimestamp;
  const cwd = asString(record.cwd);
  if (cwd != null) {
    result.firstCwd ??= cwd;
    result.cwd = cwd;
  }
  const branch = asString(record.gitBranch);
  if (branch != null) result.gitBranch = branch;
  result.sessionId ??= asString(record.sessionId);
  result.entrypoint ??= asString(record.entrypoint);

  if (record.type === 'assistant') {
    const model = asString(record.message?.model);
    if (model != null) result.model = model;
    const text = assistantText(record);
    if (text != null) {
      result.lastAssistantMessage = text;
      // Read from the SAME record in the same pass, so the text and its
      // timestamp can never describe different records.
      result.lastAssistantMessageAt = timestamp;
    }
    return;
  }

  // A user record, or a message Justin queued while Claude worked (D-18B):
  // the same "substantive" either way, so the last thing he said is right
  // even when he said it mid-turn.
  let text: string | null = null;
  let at: string | null = null;
  if (record.type === 'user') {
    text = substantiveUserText(record);
    at = timestamp;
  } else if (record.type === 'attachment') {
    text = queuedPromptText(record);
    at = queuedPromptTimestamp(record);
  }
  if (text == null) return;
  if (result.firstUserMessage == null) {
    result.firstUserMessage = text;
    result.firstUserMessageAt = at;
  }
  result.lastUserMessage = text;
  result.lastUserMessageAt = at;
}

/** What `fold` says, failures and resume command included. Reads `fold`, never changes it. */
export function finishMessagesFold(fold: MessagesFold): TranscriptMessages {
  const {malformed, lastIndex, lastMalformedIndex} = fold;
  const failures: string[] = [];
  const result: TranscriptMessages = {...fold.result, failures};
  const {transcriptPath} = result;

  // A partially-written LAST line is normal on a live transcript and is not a
  // measurement failure; a bad line anywhere else is one.
  const trailingPartial = lastMalformedIndex === lastIndex && malformed > 0;
  const realMalformed = trailingPartial ? malformed - 1 : malformed;
  if (realMalformed > 0) {
    failures.push(
      `transcript: ${realMalformed} line(s) in ${transcriptPath} were not valid JSON and were skipped`,
    );
  }

  if (result.firstUserMessage == null) {
    failures.push(
      `firstUserMessage: no human-authored user record found in ${transcriptPath}`,
    );
  }
  if (result.lastUserMessage == null) {
    failures.push(
      `lastUserMessage: no human-authored user record found in ${transcriptPath}`,
    );
  }
  if (result.lastAssistantMessage == null) {
    failures.push(
      `lastAssistantMessage: no assistant record with text found in ${transcriptPath}`,
    );
  }

  const resume = buildResumeCommand({
    firstCwd: result.firstCwd,
    lastCwd: result.cwd,
    sessionId: result.sessionId,
    transcriptPath,
  });
  result.resumeCommand = resume.command;
  result.resumeCwd = resume.cwd;
  result.resumeCwdSource = resume.source;
  if (resume.failure != null) failures.push(resume.failure);

  return result;
}

/** `extractTranscriptMessages`' fold, over any line source. */
function messagesOfLines(
  transcriptPath: string,
  eachLine: EachLine,
): TranscriptMessages {
  const fold = newMessagesFold(transcriptPath);
  eachLine((line, index) => {
    messagesFoldLine(fold, line, index);
  });
  return finishMessagesFold(fold);
}

/**
 * Everything a thread needs to know about one session's transcript (K1).
 *
 * THROWS when the file cannot be opened or stat'd. Everything else it cannot
 * measure is null-plus-a-named-failure.
 */
export function extractTranscriptMessages(
  transcriptPath: string,
): TranscriptMessages {
  // Fails loudly here rather than producing an all-null "measurement".
  statSync(transcriptPath);
  return messagesOfLines(transcriptPath, (onLine) => {
    forEachTranscriptLine(transcriptPath, onLine);
  });
}

/**
 * `extractTranscriptMessages` over a transcript's bytes, already read whole
 * (the transcript cache, home-base-9uzxw.11): the same lines, the same fold.
 */
export function transcriptMessagesOfBytes(
  bytes: Buffer,
  transcriptPath: string,
): TranscriptMessages {
  return messagesOfLines(transcriptPath, (onLine) => {
    forEachBytesLine(bytes, onLine);
  });
}

// ---------------------------------------------------------------------------
// The last record's time, from the tail (home-base-vzwbj.4.3)
// ---------------------------------------------------------------------------

/** The first window `readLastRecordTimestamp` reads from the end. */
const LAST_RECORD_WINDOW_BYTES = 256 * 1024;

export type LastRecordRead =
  | {at: string; kind: 'found'}
  | {kind: 'failed'; reason: string}
  | {kind: 'none'; reason: string};

/**
 * The text of bytes [start, start + length) of a transcript, as much as could
 * be read (home-base-9uzxw.11). The tail readers below take one, so the same
 * window walk runs over an open file or over bytes the transcript cache
 * already holds: one algorithm, so the two cannot drift.
 */
type WindowText = (start: number, length: number) => string;

function fdWindowText(fd: number): WindowText {
  return (start, length) => {
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const bytes = readSync(fd, buffer, read, length - read, start + read);
      if (bytes === 0) break;
      read += bytes;
    }
    return buffer.toString('utf8', 0, read);
  };
}

function bytesWindowText(bytes: Buffer): WindowText {
  return (start, length) => bytes.toString('utf8', start, start + length);
}

/** `readLastRecordTimestamp`'s walk, over any window source. */
function lastRecordIn(
  windowText: WindowText,
  size: number,
  path: string,
  options: {sidechain?: boolean},
): LastRecordRead {
  for (let window = LAST_RECORD_WINDOW_BYTES; ; window *= 2) {
    const length = Math.min(size, window);
    const start = size - length;
    let text = windowText(start, length);
    // Started mid-file: the first fragment is half a line. Drop it.
    if (start > 0) {
      const newline = text.indexOf('\n');
      text = newline === -1 ? '' : text.slice(newline + 1);
    }
    const lines = text.split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index] ?? '';
      if (line.trim() === '') continue;
      let record: TranscriptRecord;
      try {
        record = JSON.parse(line) as TranscriptRecord;
      } catch {
        // A partial last line on a live transcript; keep walking back.
        continue;
      }
      // P5 and F6 (home-base-vzwbj.4.9), D8 (home-base-5igc3.113): the one
      // rule for what dates activity, sidechains by the caller's option.
      const timestamp = activityTimestamp(record, options);
      if (timestamp != null) return {at: timestamp, kind: 'found'};
    }
    if (start === 0) {
      return {
        kind: 'none',
        reason: `no user or assistant record in ${path} carries a timestamp`,
      };
    }
  }
}

/**
 * The timestamp of the transcript's last CONVERSATION record — the last
 * non-sidechain `type: user` or `type: assistant` record carrying one (a tool
 * result is a user record; hook, system and attachment records do not count:
 * they are written at the yield, home-base-vzwbj.4.9 P5); NEVER the file
 * mtime, which a cmux resume touches — read from the END of the file instead
 * of a full pass. It is `extractTranscriptMessages`' `lastTimestamp` by the
 * same rule, `activityTimestamp` (home-base-5igc3.113 D8).
 *
 * Status report v4 asks "is this session working right now?" (epic
 * home-base-vzwbj.4 D2: last record under 3 minutes old) for every session it
 * shows, and a full streaming parse of a 30 MB transcript per session is the
 * wrong price for one timestamp. The window starts at 256 KB and doubles until
 * a timestamped record is found or the whole file has been read. `none` is
 * measured (no record carries a timestamp); `failed` is not.
 */
export function readLastRecordTimestamp(
  path: string,
  options: {sidechain?: boolean} = {},
): LastRecordRead {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    return {
      kind: 'failed',
      reason: `could not open ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  try {
    const size = statSync(path).size;
    return lastRecordIn(fdWindowText(fd), size, path, options);
  } catch (error) {
    return {
      kind: 'failed',
      reason: `could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    closeSync(fd);
  }
}

/**
 * `readLastRecordTimestamp` over a transcript's bytes, already read whole
 * (the transcript cache, home-base-9uzxw.11). Never `failed`: there is no read
 * left to fail.
 */
export function lastRecordTimestampOfBytes(
  bytes: Buffer,
  path: string,
  options: {sidechain?: boolean} = {},
): LastRecordRead {
  return lastRecordIn(bytesWindowText(bytes), bytes.length, path, options);
}

/** The tool a helper agent hands its report back with; its result ends the helper's transcript. */
export const HANDBACK_TOOL = 'SubagentHandback';

/**
 * D2 (home-base-yd1co.2): an in-flight helper whose newest record is this old
 * or older is no longer evidence of anything, and its session falls through to
 * the verdict it would otherwise get. About 3 times the longest wait measured
 * on a helper's own background shell (40.1 minutes, 15 waits, 2026-11-07).
 * Between `HELPER_WINDOW_MS` (session-status.ts) and this, the session reads
 * ❔ Unknown. It lives here, beside the reader, because `readHelperTail` needs
 * it too and this module imports nothing from the status code.
 */
export const HELPER_QUIET_LIMIT_MS = 2 * 60 * 60_000;

export type HelperTailRead =
  | {at: string | null; inFlight: boolean; kind: 'found'}
  | {kind: 'failed'; reason: string}
  | {kind: 'none'; reason: string};

function contentBlocks(record: TranscriptRecord): Record<string, unknown>[] {
  const content = record.message?.content;
  if (!Array.isArray(content)) return [];
  return content.filter(
    (block): block is Record<string, unknown> =>
      block != null && typeof block === 'object',
  );
}

/** The background shells a transcript launched and never heard back from. */
export type OpenShellsRead =
  | {kind: 'failed'; reason: string}
  | {kind: 'read'; open: string[]};

const TASK_NOTIFICATION =
  /<task-notification>([\s\S]*?)<\/task-notification>/gu;
const TASK_ID = /<task-id>\s*([^<\s]+)\s*<\/task-id>/u;

/** Every task id a text's `<task-notification>` elements name. */
function notifiedTaskIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(TASK_NOTIFICATION)) {
    const id = TASK_ID.exec(match[1] ?? '')?.[1];
    if (id != null) ids.push(id);
  }
  return ids;
}

/**
 * Where a task notification's text sits (pkg CLAUDE.md, "Background work in a
 * transcript"; measured again 2026-11-07 on helper a3909f4b, Claude Code
 * 2.1.319): a user record's string content when the agent is idle, wrapped in
 * "[SYSTEM NOTIFICATION - NOT USER INPUT]" text, or a `queued_command`
 * attachment's `prompt` when it is busy. Null for any other record.
 */
function notificationText(record: TranscriptRecord): string | null {
  if (record.type === 'user') {
    const content = record.message?.content;
    if (typeof content === 'string') return content;
    const texts = contentBlocks(record)
      .filter((block) => block.type === 'text')
      .map((block) => asString(block.text))
      .filter((text): text is string => text != null);
    return texts.length > 0 ? texts.join('\n') : null;
  }
  if (
    record.type === 'attachment' &&
    record.attachment?.type === 'queued_command'
  ) {
    return asString(record.attachment.prompt);
  }
  return null;
}

/** A Bash tool result's `toolUseResult.backgroundTaskId`: the launch of a background shell. */
function backgroundTaskIdOf(record: TranscriptRecord): string | null {
  if (record.type !== 'user') return null;
  const result = record.toolUseResult;
  if (result == null || typeof result !== 'object') return null;
  return asString((result as Record<string, unknown>).backgroundTaskId);
}

/** Every line of a transcript, from whichever source holds it. */
type EachLine = (onLine: (line: string, index: number) => void) => void;

/**
 * One line into the set of open background shells (`readOpenBackgroundShells`'
 * loop body; home-base-9uzxw.16 folds a grown transcript with it). The set's
 * insertion order is the answer's order.
 */
export function openShellsFoldLine(open: Set<string>, line: string): void {
  const launch = line.includes('backgroundTaskId');
  const note = line.includes('<task-notification>');
  if (!launch && !note) return;
  let record: TranscriptRecord;
  try {
    record = JSON.parse(line) as TranscriptRecord;
  } catch {
    // A partial last line on a live transcript.
    return;
  }
  if (launch) {
    const id = backgroundTaskIdOf(record);
    if (id != null) open.add(id);
  }
  if (note) {
    const text = notificationText(record);
    if (text != null) {
      for (const id of notifiedTaskIds(text)) open.delete(id);
    }
  }
}

/** `readOpenBackgroundShells`' scan, over any line source. */
function openShellsOfLines(eachLine: EachLine): string[] {
  const open = new Set<string>();
  eachLine((line) => {
    openShellsFoldLine(open, line);
  });
  return [...open];
}

/**
 * D1 (home-base-yd1co.2): the background shells this transcript launched with
 * no LATER task notification naming them, read over the WHOLE file (a launch
 * can sit megabytes before the tail). Only lines that mention a launch or a
 * notification are parsed. An unreadable file fails, naming it (critical rule
 * 7): "could not read" is never "no shell open".
 */
export function readOpenBackgroundShells(path: string): OpenShellsRead {
  try {
    return {
      kind: 'read',
      open: openShellsOfLines((onLine) => {
        forEachTranscriptLine(path, onLine);
      }),
    };
  } catch (error) {
    return {
      kind: 'failed',
      reason: `could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * D1: whether a text-ended tail needs the whole-file scan. Only a tail younger
 * than `HELPER_QUIET_LIMIT_MS` can change any verdict (an older in-flight
 * helper counts for nothing, D2); one whose time cannot be read is scanned.
 */
function worthScanning(at: string | null, now: Date): boolean {
  if (at == null) return true;
  const ms = Date.parse(at);
  return Number.isNaN(ms) || now.getTime() - ms < HELPER_QUIET_LIMIT_MS;
}

/**
 * What a helper's tail says, before the clock is consulted (home-base-9uzxw.11):
 * a function of the file's bytes alone, so the transcript cache can keep it.
 * `textEnded` is the D1 case whose verdict depends on `now` and, when the tail
 * is young, on the open background shells.
 */
type HelperTailShape =
  | {at: string | null; kind: 'found'; tail: 'finished' | 'inFlight'}
  | {at: string | null; kind: 'found'; tail: 'textEnded'}
  | {kind: 'none'; reason: string};

/** `readHelperTail`'s window walk, over any window source. */
function helperTailIn(
  windowText: WindowText,
  size: number,
  path: string,
): HelperTailShape {
  for (let window = LAST_RECORD_WINDOW_BYTES; ; window *= 2) {
    const length = Math.min(size, window);
    const start = size - length;
    let text = windowText(start, length);
    if (start > 0) {
      const newline = text.indexOf('\n');
      text = newline === -1 ? '' : text.slice(newline + 1);
    }
    const records: TranscriptRecord[] = [];
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const record = JSON.parse(line) as TranscriptRecord;
        if (record.type === 'user' || record.type === 'assistant') {
          records.push(record);
        }
      } catch {
        // A partial last line on a live transcript.
      }
    }
    const last = records.at(-1);
    if (last == null) {
      if (start === 0) {
        return {
          kind: 'none',
          reason: `no user or assistant record in ${path}`,
        };
      }
      continue;
    }
    const at =
      records
        .map((record) => asString(record.timestamp))
        .findLast((value) => value != null) ?? null;
    if (at == null && start > 0) continue;
    const blocks = contentBlocks(last);
    if (last.type === 'assistant') {
      const tools = blocks
        .filter((block) => block.type === 'tool_use')
        .map((block) => block.name);
      const thinkingOnly =
        blocks.length > 0 && blocks.every((block) => block.type === 'thinking');
      if (tools.some((name) => name !== HANDBACK_TOOL) || thinkingOnly) {
        return {at, kind: 'found', tail: 'inFlight'};
      }
      // A handback is final whatever shell is still open (D1).
      if (tools.length > 0) return {at, kind: 'found', tail: 'finished'};
      // D1: text with no tool_use is a finish, or a wait on its own shell.
      return {at, kind: 'found', tail: 'textEnded'};
    }
    const answered = blocks
      .filter((block) => block.type === 'tool_result')
      .map((block) => block.tool_use_id);
    if (answered.length === 0) return {at, kind: 'found', tail: 'inFlight'};
    const names = new Map<unknown, unknown>();
    for (const record of records) {
      for (const block of contentBlocks(record)) {
        if (block.type === 'tool_use') names.set(block.id, block.name);
      }
    }
    const unresolved = answered.some((id) => !names.has(id));
    if (unresolved && start > 0) continue;
    const handedBack = answered.some((id) => names.get(id) === HANDBACK_TOOL);
    return {at, kind: 'found', tail: handedBack ? 'finished' : 'inFlight'};
  }
}

/** The tail's verdict at `now`; `openShells` runs only for a young text-ended tail (D1). */
function finishHelperTail(
  shape: HelperTailShape,
  now: Date,
  openShells: () => OpenShellsRead,
): HelperTailRead {
  if (shape.kind === 'none') return shape;
  const {at} = shape;
  if (shape.tail !== 'textEnded') {
    return {at, inFlight: shape.tail === 'inFlight', kind: 'found'};
  }
  if (!worthScanning(at, now)) return {at, inFlight: false, kind: 'found'};
  const shells = openShells();
  if (shells.kind === 'failed') return shells;
  return {at, inFlight: shells.open.length > 0, kind: 'found'};
}

/**
 * A subagent (helper agent) transcript's tail, in ONE backwards read
 * (home-base-j8q3e.1.10 F10): the newest conversation record's timestamp,
 * as `readLastRecordTimestamp(path, {sidechain: true})` gives it, and whether
 * the helper is still IN FLIGHT. Measured on the conductor session's 14
 * helpers (2026-10-15): all 12 finished ones, players and general-purpose
 * alike, end with a user record whose tool_result answers SubagentHandback;
 * the 2 running ones end with an assistant tool_use (Bash). So the last
 * conversation record says it:
 *
 *   in flight  an assistant record with a tool_use other than SubagentHandback;
 *              an assistant record of thinking only; a user record that does
 *              not answer SubagentHandback (a tool result, the prompt, a task
 *              notification); an assistant record ending in text with no
 *              tool_use WHILE a background shell it launched is open (D1)
 *   finished   an assistant record handing back (its result not yet written),
 *              or the handback's result, whatever shell is still open; an
 *              assistant record ending in text with no tool_use and no open
 *              shell
 *
 * D1 (home-base-yd1co.2): a helper that starts a background shell and ends its
 * turn to wait for it writes exactly the text-ended record; the shell's
 * notification wakes it later. Measured 2026-11-07: 15 of the 15 helper gaps of
 * 14 minutes or more that ended in text had an open shell. The open shells come
 * from `readOpenBackgroundShells`, a whole-file scan run only for a text-ended
 * tail younger than `HELPER_QUIET_LIMIT_MS` (`now`, default the real clock):
 * in every other case the verdict is the same either way.
 *
 * A tool_result's tool is looked up by id in the records before it; the
 * window doubles until that id is found or the whole file has been read (an
 * id found nowhere answers no handback).
 */
export function readHelperTail(
  path: string,
  options: {now?: Date} = {},
): HelperTailRead {
  const now = options.now ?? new Date();
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    return {
      kind: 'failed',
      reason: `could not open ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  try {
    const size = statSync(path).size;
    return finishHelperTail(
      helperTailIn(fdWindowText(fd), size, path),
      now,
      () => readOpenBackgroundShells(path),
    );
  } catch (error) {
    return {
      kind: 'failed',
      reason: `could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    closeSync(fd);
  }
}

/**
 * A helper tail as the transcript cache keeps it: the shape, plus the open
 * background shells when the tail is text-ended (scanned from the same bytes,
 * whatever the clock says, so the entry holds nothing but the file's facts).
 */
export type HelperTailFacts =
  | {
      at: string | null;
      kind: 'found';
      openShells: string[] | null;
      tail: 'finished' | 'inFlight' | 'textEnded';
    }
  | {kind: 'none'; reason: string};

/** `HelperTailFacts` of a transcript's bytes, already read whole. */
export function helperTailFactsOfBytes(
  bytes: Buffer,
  path: string,
): HelperTailFacts {
  const shape = helperTailIn(bytesWindowText(bytes), bytes.length, path);
  if (shape.kind === 'none') return shape;
  return {
    ...shape,
    openShells:
      shape.tail === 'textEnded'
        ? openShellsOfLines((onLine) => {
            forEachBytesLine(bytes, onLine);
          })
        : null,
  };
}

/** `readHelperTail`'s answer from cached facts, at `options.now` (default the real clock). */
export function helperTailFromFacts(
  facts: HelperTailFacts,
  options: {now?: Date} = {},
): HelperTailRead {
  if (facts.kind === 'none') return facts;
  const {at, openShells, tail} = facts;
  return finishHelperTail(
    {at, kind: 'found', tail},
    options.now ?? new Date(),
    () =>
      openShells == null
        ? {kind: 'failed', reason: 'the cached helper tail holds no shell scan'}
        : {kind: 'read', open: openShells},
  );
}

// ---------------------------------------------------------------------------
// A helper tail folded from a transcript's new lines (home-base-9uzxw.16)
// ---------------------------------------------------------------------------

/*
 * `helperTailIn`'s window walk gives what a whole-file pass would: its window
 * is always a suffix of the file's lines and only grows, so the last user or
 * assistant record, the newest timestamp among them and the newest tool_use
 * naming an id are the file's own once the window holds them (it grows until
 * it does, or reaches the start). So a transcript that only grew needs, from
 * its old lines, just the old answer and which tool ids a SubagentHandback
 * tool_use named last; the new lines supply the rest. The equality with
 * `helperTailFactsOfBytes` is tested step by step
 * (tests/thread-transcript-fold.test.ts).
 */

/**
 * A tool id as `helperTailIn`'s Map compares it (SameValueZero): the type and
 * the value. Null for an object id, which no other parsed value equals.
 */
function toolIdKey(id: unknown): string | null {
  if (id != null && typeof id === 'object') return null;
  return `${typeof id}:${String(id)}`;
}

/** A user or assistant record's tool_use blocks into the handback set: the newest name per id wins. */
function handbackFoldRecord(keys: Set<string>, record: TranscriptRecord): void {
  for (const block of contentBlocks(record)) {
    if (block.type !== 'tool_use') continue;
    const key = toolIdKey(block.id);
    if (key == null) continue;
    if (block.name === HANDBACK_TOOL) keys.add(key);
    else keys.delete(key);
  }
}

/**
 * One line into the set of tool ids whose newest tool_use, in a user or
 * assistant record, names SubagentHandback. Only lines that can hold a
 * tool_use are parsed: the type `"tool_use"` appears literally, or the line
 * holds a `\u` escape (the only other way JSON can spell it), so the filter
 * loses no record.
 */
export function handbackFoldLine(keys: Set<string>, line: string): void {
  if (!line.includes('"tool_use"') && !line.includes('\\u')) return;
  if (line.trim() === '') return;
  let record: TranscriptRecord;
  try {
    record = JSON.parse(line) as TranscriptRecord;
  } catch {
    return;
  }
  if (record.type !== 'user' && record.type !== 'assistant') return;
  handbackFoldRecord(keys, record);
}

/** The tail shape of the file's last user or assistant record (`helperTailIn` once its window holds everything it needs). */
function helperTailOfLast(
  last: TranscriptRecord,
  at: string | null,
  handback: Set<string>,
): HelperTailShape {
  const blocks = contentBlocks(last);
  if (last.type === 'assistant') {
    const tools = blocks
      .filter((block) => block.type === 'tool_use')
      .map((block) => block.name);
    const thinkingOnly =
      blocks.length > 0 && blocks.every((block) => block.type === 'thinking');
    if (tools.some((name) => name !== HANDBACK_TOOL) || thinkingOnly) {
      return {at, kind: 'found', tail: 'inFlight'};
    }
    if (tools.length > 0) return {at, kind: 'found', tail: 'finished'};
    return {at, kind: 'found', tail: 'textEnded'};
  }
  const answered = blocks
    .filter((block) => block.type === 'tool_result')
    .map((block) => block.tool_use_id);
  if (answered.length === 0) return {at, kind: 'found', tail: 'inFlight'};
  const handedBack = answered.some((id) => {
    const key = toolIdKey(id);
    return key != null && handback.has(key);
  });
  return {at, kind: 'found', tail: handedBack ? 'finished' : 'inFlight'};
}

/**
 * The helper tail of a file that only grew: `old` is its facts before, and
 * `region` its new bytes, starting on a line boundary. `handback` (`handbackFoldLine`
 * over the old lines, or an earlier fold) and `shells` (the open shells
 * in their order) are advanced through the new lines in place. Returns what
 * `helperTailFactsOfBytes` gives for the whole file.
 */
export function foldHelperTail(input: {
  handback: Set<string>;
  old: HelperTailFacts;
  path: string;
  region: Buffer;
  shells: Set<string>;
}): HelperTailFacts {
  const {handback, old, path, region, shells} = input;
  const seen: {at: string | null; last: TranscriptRecord | null} = {
    at: null,
    last: null,
  };
  forEachBytesLine(region, (line) => {
    openShellsFoldLine(shells, line);
    if (line.trim() === '') return;
    let record: TranscriptRecord;
    try {
      record = JSON.parse(line) as TranscriptRecord;
    } catch {
      return;
    }
    if (record.type !== 'user' && record.type !== 'assistant') return;
    seen.last = record;
    seen.at = asString(record.timestamp) ?? seen.at;
    handbackFoldRecord(handback, record);
  });
  let shape: HelperTailShape;
  if (seen.last == null) {
    if (old.kind === 'none') {
      return {kind: 'none', reason: `no user or assistant record in ${path}`};
    }
    shape = {at: old.at, kind: 'found', tail: old.tail};
  } else {
    const oldAt = old.kind === 'found' ? old.at : null;
    shape = helperTailOfLast(seen.last, seen.at ?? oldAt, handback);
  }
  if (shape.kind === 'none') return shape;
  // The same construction as `helperTailFactsOfBytes`, so the keys come out
  // in the same order and the cached JSON is byte-identical.
  return {
    ...shape,
    openShells: shape.tail === 'textEnded' ? [...shells] : null,
  };
}

// ---------------------------------------------------------------------------
// Every turn (K10 e)
// ---------------------------------------------------------------------------

/** One message of a turn: its text (same rules as K2/K3), when, and where. */
export interface TurnMessage {
  at: string | null;
  cwd: string | null;
  text: string;
}

/**
 * One human turn: a substantive user message and EVERY yield Claude made before
 * the next one (K10 e, home-base-k0b8n.18 D-18A).
 *
 * `user` is null for exactly one case — Claude text that comes BEFORE the first
 * substantive user message (a session opened by a bare `/command`, whose
 * envelope K2 renders as nothing). Dropping that text would make the most
 * important reply of such a session unsearchable, so it becomes a leading turn
 * with no user half rather than vanishing.
 *
 * `yields` holds one entry per Stop, in file order. It has more than one when
 * Claude yielded several times with no human message between — a conductor
 * woken by task notifications yields at every one of them. It is empty when the
 * turn has no text-bearing assistant record at all: a turn that died mid-tool,
 * or the live tail of a session still thinking.
 */
export interface TranscriptTurn {
  user: TurnMessage | null;
  yields: TurnMessage[];
}

export interface TranscriptTurns {
  entrypoint: string | null;
  /** One line per thing that could not be read. Never silently empty. */
  failures: string[];
  /**
   * The first and last record's cwd, by exactly `extractTranscriptMessages`'s
   * rule (any non-sidechain record that carries one), so `buildResumeCommand`
   * fed these gives the command the backfill computes (home-base-k0b8n.15).
   */
  firstCwd: string | null;
  lastCwd: string | null;
  /**
   * The last CONVERSATION record's timestamp, by `extractTranscriptMessages`'
   * rule (`activityTimestamp`, home-base-5igc3.113 D8); null when none
   * carries one. Never the file mtime (see K1).
   */
  lastTimestamp: string | null;
  sessionId: string | null;
  transcriptPath: string;
  turns: TranscriptTurn[];
}

/**
 * Every turn of a session, in file order: each substantive user message and
 * its YIELDS (K10 e, home-base-k0b8n.18).
 *
 * A YIELD IS A STOP (D-18A). At every Stop marker (`isStopMarker`) the last
 * text-bearing assistant record since the previous yield is emitted. That is
 * the text the Stop hook's `last_assistant_message` carries, so a backfilled
 * log and a live one converge on it. The old rule — one yield per human
 * message — kept only the last of a conductor's many task-notification Stops
 * and lost the rest (15 of 19 on session 5a3c3420). Everything Claude said
 * between Stops — "let me check X", the narration between tool calls — is not
 * a yield. A tool_use-only tail is skipped by construction: `assistantText`
 * returns null for it, so the previous text-bearing record stays the yield
 * (K3).
 *
 * TWO FALLBACKS, for a turn that ended with no Stop marker:
 *  - the next substantive USER RECORD emits what is pending — an Esc-interrupted
 *    turn, or a session with no markers at all (`claude -p`, very old ones);
 *  - the END OF THE FILE emits what is pending — the live tail.
 * Each text is emitted at most once: whichever rule fires first consumes it.
 *
 * A QUEUED PROMPT (D-18B, `queuedPromptText`) opens a new turn but emits
 * NOTHING: it is injected INTO the running turn, which goes on to its own
 * Stop, so the narration before it was never a yield. Measured: 224 of the
 * 228 queued human prompts on this machine arrived mid-turn.
 *
 * SAME DEFINITIONS AS `extractTranscriptMessages` — `substantiveUserText`,
 * `queuedPromptText` and `assistantText`, one streaming pass, sidechains
 * excluded — so "substantive" and "noise" exist exactly once (K1). THROWS on an
 * unreadable file, like the extractor: "could not open" must not look like "no
 * turns".
 */
export function extractTranscriptTurns(
  transcriptPath: string,
): TranscriptTurns {
  statSync(transcriptPath);

  const result: TranscriptTurns = {
    entrypoint: null,
    failures: [],
    firstCwd: null,
    lastCwd: null,
    lastTimestamp: null,
    sessionId: null,
    transcriptPath,
    turns: [],
  };
  let current: TranscriptTurn | null = null;
  // The last text-bearing assistant record not yet emitted as a yield.
  let pending: TurnMessage | null = null;
  let malformed = 0;
  let lastMalformedIndex = -1;
  let lastIndex = -1;

  const emitPending = (): void => {
    if (pending == null) return;
    if (current == null) {
      current = {user: null, yields: []};
      result.turns.push(current);
    }
    current.yields.push(pending);
    pending = null;
  };
  const openTurn = (user: TurnMessage): void => {
    current = {user, yields: []};
    result.turns.push(current);
  };

  forEachTranscriptLine(transcriptPath, (line, index) => {
    lastIndex = index;
    if (line.trim() === '') return;
    let record: TranscriptRecord;
    try {
      record = JSON.parse(line) as TranscriptRecord;
    } catch {
      malformed += 1;
      lastMalformedIndex = index;
      return;
    }
    if (record.isSidechain === true) return;
    const timestamp = asString(record.timestamp);
    // D8 (home-base-5igc3.113): only a conversation record dates activity.
    result.lastTimestamp = activityTimestamp(record) ?? result.lastTimestamp;
    result.sessionId ??= asString(record.sessionId);
    result.entrypoint ??= asString(record.entrypoint);
    const cwd = asString(record.cwd);
    if (cwd != null) {
      result.firstCwd ??= cwd;
      result.lastCwd = cwd;
    }

    if (isStopMarker(record)) {
      emitPending();
      return;
    }
    if (record.type === 'user') {
      const text = substantiveUserText(record);
      if (text == null) return;
      // A new human turn with no Stop since the last text: an interrupted
      // turn, whose last text is still its yield.
      emitPending();
      openTurn({at: timestamp, cwd, text});
      return;
    }
    if (record.type === 'attachment') {
      const text = queuedPromptText(record);
      if (text == null) return;
      // Mid-turn: `pending` stays pending for this turn's own Stop.
      openTurn({at: queuedPromptTimestamp(record), cwd, text});
      return;
    }
    if (record.type === 'assistant') {
      const text = assistantText(record);
      if (text == null) return;
      pending = {at: timestamp, cwd, text};
    }
  });
  emitPending();

  const trailingPartial = lastMalformedIndex === lastIndex && malformed > 0;
  const realMalformed = trailingPartial ? malformed - 1 : malformed;
  if (realMalformed > 0) {
    result.failures.push(
      `transcript: ${realMalformed} line(s) in ${transcriptPath} were not valid JSON and were skipped`,
    );
  }
  return result;
}
