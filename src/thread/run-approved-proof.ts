/**
 * The two proofs `thread run-approved` reads from Claude Code's own session
 * transcripts (home-base-vy95a.17.1 D1, D3 checks 3 and 4). PURE but for
 * reading files under `root`, which the caller passes: the CLI passes
 * `approvalTranscriptsRoot()` and nothing else, tests pass a fixture tree.
 *
 * D1: a session can write beads, ~/Dev/threads and ~/.local/state, so
 * nothing there proves anything; the sandbox write-denies ~/.claude/projects.
 * So the root is <home>/.claude/projects, with <home> read from the password
 * database (approvalTranscriptsRoot), never `$HOME`,
 * `JUSTIN_THREADS_TRANSCRIPTS_ROOT` or a flag: an env prefix on the command
 * line would point it at a forged tree.
 *
 * Record shapes, observed in real transcripts (2026-11-28, Claude Code
 * 2.1.332): a prompt Justin typed is `type: "user"`, `message.role: "user"`,
 * `origin: {kind: "human"}`, `promptSource: "typed"` (or `"queued"`), no
 * `isMeta`, with a top-level `timestamp` and `cwd`. A peer message is
 * `origin.kind: "peer"`, `isMeta: true`. A Bash call is a `type: "assistant"`
 * record holding a `tool_use` block (`name: "Bash"`, `input.command`), and its
 * result is a later `type: "user"` record holding a `tool_result` block with
 * the same `tool_use_id`. `type: "api-request-blob"` records copy whole
 * requests, tool calls included: only `assistant` and `user` records count.
 *
 * Critical rule 7: a transcript that cannot be read or parsed is a refusal
 * that names the file, never "no approval found".
 */

import {spawnSync} from 'node:child_process';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {basename, join} from 'node:path';

import {SDK_BIN_BY_PATH} from '../sdk-invocation';
import {parseInstant} from './answer-store';
import {stripHarnessNoise} from './transcript-messages';

/**
 * D1: the ONE root the CLI reads proofs from. No env, no flag.
 *
 * NOT `os.userInfo().homedir`, which D1 named: under Bun it follows `$HOME`
 * (measured 2026-11-28 on bun 1.4.5: with HOME=/tmp/forged-home-probe and
 * USER=nobody, `userInfo()` returned that homedir and username "nobody"), so
 * an env prefix would point it at a forged tree. The criterion 5 test caught
 * it. The home directory is read from the password database for this
 * process's uid instead, by absolute path so `$PATH` cannot swap the program:
 * `/usr/bin/id -P` on macOS, `/usr/bin/getent passwd <uid>` elsewhere. Both
 * print a passwd line whose second-to-last field is the home directory. Any
 * doubt is an error, never a guess (critical rule 7).
 */
export function approvalTranscriptsRoot():
  | {kind: 'found'; root: string}
  | {kind: 'unknown'; reason: string} {
  const uid = process.getuid?.();
  if (uid == null) {
    return {kind: 'unknown', reason: 'this process has no uid to look up'};
  }
  const cmd =
    process.platform === 'darwin'
      ? ['/usr/bin/id', '-P']
      : ['/usr/bin/getent', 'passwd', String(uid)];
  const child = spawnSync(cmd[0] ?? '', cmd.slice(1), {
    encoding: 'utf8',
    env: {},
  });
  const line = (child.stdout ?? '').trim();
  const fields = line.split(':');
  const home = fields.at(-2) ?? '';
  if (child.status !== 0 || fields.length < 7 || fields[2] !== String(uid)) {
    return {
      kind: 'unknown',
      reason: `${cmd.join(' ')} did not print this user's password entry (exit ${child.status ?? 'none'}: ${JSON.stringify(line.slice(0, 120))})`,
    };
  }
  if (!home.startsWith('/')) {
    return {
      kind: 'unknown',
      reason: `${cmd.join(' ')} printed no home directory (${JSON.stringify(home)})`,
    };
  }
  return {kind: 'found', root: join(home, '.claude', 'projects')};
}

/** The two spellings of `thread ask` an ask proof may start with (D3 3a). */
export const ASK_PROOF_PREFIXES = [
  `${SDK_BIN_BY_PATH} thread ask `,
  'bun run justin-sdk thread ask ',
] as const;

/** D3 3c: none of these may stand outside a single-quoted segment. */
const OUTSIDE_QUOTES_FORBIDDEN = /[;&|$<>`\n\r]/;

/**
 * D3 check 3, on the text of one Bash call: why it is not a `thread ask`
 * that names `run`, or null when it is.
 *
 * (a) It starts with one of ASK_PROOF_PREFIXES, so nothing comes before it.
 * (b) It names `--run '<run>'`. The `--run` must stand outside every quote,
 *     exactly once, and the single-quoted word after it must be `run`, so a
 *     `--context "--run '…'"` decoy names nothing.
 * (c) With every single-quoted segment removed, it holds none of
 *     `; & | $ < >`, a backtick or a newline. The scan follows the shell: a
 *     `'` inside double quotes, or after a backslash, starts no segment, so a
 *     `"don't"` cannot hide a `;` behind a false segment. An unclosed quote is
 *     refused.
 */
export function askCommandProblem(command: string, run: string): null | string {
  if (!ASK_PROOF_PREFIXES.some((prefix) => command.startsWith(prefix))) {
    return `it does not start with ${ASK_PROOF_PREFIXES.map((p) => JSON.stringify(p.trim())).join(' or ')}`;
  }
  let outside = '';
  const runWords: string[] = [];
  let state: 'double' | 'normal' = 'normal';
  let i = 0;
  while (i < command.length) {
    const char = command.charAt(i);
    if (char === '\\') {
      outside += command.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (state === 'double') {
      outside += char;
      if (char === '"') state = 'normal';
      i += 1;
      continue;
    }
    if (char === '"') {
      outside += char;
      state = 'double';
      i += 1;
      continue;
    }
    if (char === "'") {
      const end = command.indexOf("'", i + 1);
      if (end === -1) return 'a single quote is not closed';
      const segment = command.slice(i + 1, end);
      // (b): the segment is the value of a `--run ` written just before it,
      // outside every quote, and the word ends with it (`'x'y` is one word,
      // xy, to the shell).
      if (outside.endsWith(' --run ')) {
        const after = command.charAt(end + 1);
        if (after !== '' && !/\s/.test(after)) {
          return 'the word after --run does not end at its closing quote';
        }
        runWords.push(segment);
      }
      outside += "''";
      i = end + 1;
      continue;
    }
    outside += char;
    i += 1;
  }
  if (state === 'double') return 'a double quote is not closed';
  const forbidden = OUTSIDE_QUOTES_FORBIDDEN.exec(outside);
  if (forbidden != null) {
    return `outside single quotes it holds ${JSON.stringify(forbidden[0])}, so it may run more than thread ask`;
  }
  const runFlags = outside.match(/(?:^|\s)--run(?=[\s=]|$)/g) ?? [];
  if (runFlags.length !== 1 || runWords.length !== 1) {
    return `it names --run ${runFlags.length} times outside quotes, not once as --run '<command>'`;
  }
  if (runWords[0] !== run) {
    return `its --run '…' names another command (${JSON.stringify(runWords[0])})`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reading transcripts
// ---------------------------------------------------------------------------

/** One parsed line of a transcript, with its 1-based line number. */
interface ParsedLine {
  line: number;
  record: Record<string, unknown>;
}

type LinesRead =
  | {kind: 'read'; lines: ParsedLine[]}
  | {kind: 'unreadable'; reason: string};

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Every line of `path` that contains one of `needles` (D3: a substring
 * prefilter before JSON.parse, so the scan stays fast), parsed. A line that
 * passes the prefilter and does not parse is a refusal naming the file and
 * line, except an unterminated last line, which Claude Code may be writing
 * right now and is skipped.
 */
function readFiltered(path: string, needles: readonly string[]): LinesRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return {kind: 'unreadable', reason: `${path}: ${errorText(error)}`};
  }
  const rows = text.split('\n');
  const lines: ParsedLine[] = [];
  for (const [index, row] of rows.entries()) {
    if (!needles.some((needle) => row.includes(needle))) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row);
    } catch (error) {
      const inFlight = index === rows.length - 1 && !text.endsWith('\n');
      if (inFlight) continue;
      return {
        kind: 'unreadable',
        reason: `${path} line ${index + 1} cannot be parsed: ${errorText(error)}`,
      };
    }
    if (!isObject(parsed)) {
      return {
        kind: 'unreadable',
        reason: `${path} line ${index + 1} is not a JSON object`,
      };
    }
    lines.push({line: index + 1, record: parsed});
  }
  return {kind: 'read', lines};
}

/** The content blocks of a record's message, or null when it has none. */
function contentBlocks(record: Record<string, unknown>): unknown[] | null {
  const message = record.message;
  if (!isObject(message)) return null;
  return Array.isArray(message.content) ? message.content : null;
}

/** A record's message text: the string, or its text blocks joined. */
function messageText(record: Record<string, unknown>): null | string {
  const message = record.message;
  if (!isObject(message)) return null;
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return null;
  const texts: string[] = [];
  for (const block of message.content) {
    if (isObject(block) && block.type === 'text') {
      texts.push(typeof block.text === 'string' ? block.text : '');
    }
  }
  return texts.join('\n');
}

/** Every `<root>/<project dir>/<id>.jsonl` file (main transcripts only). */
type MainFiles =
  | {files: {path: string; sessionId: string}[]; kind: 'listed'}
  | {kind: 'unreadable'; reason: string};

function mainTranscripts(root: string): MainFiles {
  let projects: string[];
  try {
    projects = readdirSync(root);
  } catch (error) {
    return {kind: 'unreadable', reason: `${root}: ${errorText(error)}`};
  }
  const files: {path: string; sessionId: string}[] = [];
  for (const project of projects) {
    const dir = join(root, project);
    let isDir: boolean;
    try {
      isDir = statSync(dir).isDirectory();
    } catch (error) {
      return {kind: 'unreadable', reason: `${dir}: ${errorText(error)}`};
    }
    if (!isDir) continue;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (error) {
      return {kind: 'unreadable', reason: `${dir}: ${errorText(error)}`};
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      files.push({path: join(dir, name), sessionId: basename(name, '.jsonl')});
    }
  }
  return {files, kind: 'listed'};
}

// ---------------------------------------------------------------------------
// Check 3: the ask proof
// ---------------------------------------------------------------------------

/** A tool_result block's content as text: the string, or its first text block. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const first = content.find(
    (block): block is Record<string, unknown> =>
      isObject(block) && block.type === 'text',
  );
  return typeof first?.text === 'string' ? first.text : '';
}

export interface AskProofQuestion {
  beadId: string;
  /** Its `qid:<n>` number: the result's first line must name Q<n>. */
  number: number;
  /** The `Run:` line, byte-equal to `--run` (check 2). */
  run: string;
}

export type AskProof =
  | {
      /** When the `thread ask` call was made (its record's timestamp). */
      at: number;
      kind: 'found';
      line: number;
      path: string;
      resultLine: number;
      sessionId: string;
    }
  | {kind: 'refused'; reason: string};

/**
 * D3 check 3: the `thread ask --approve --run '<command>'` call that filed
 * this question, in the transcript of one of `sessionIds` (this session
 * first, then its predecessors in the handoff chain). Its result's first line
 * must be `ask <bead id> · Q<n> · …` for this question, and its record's
 * `cwd` must equal `cwdReal`. That binds the id to the command without
 * trusting the bead, which the session could rewrite after asking.
 */
export function findAskProof(input: {
  cwdReal: string;
  question: AskProofQuestion;
  root: string;
  sessionIds: readonly string[];
}): AskProof {
  const {cwdReal, question, root} = input;
  const listed = mainTranscripts(root);
  if (listed.kind === 'unreadable') {
    return {
      kind: 'refused',
      reason: `the transcripts could not be listed: ${listed.reason}`,
    };
  }
  const wanted = `ask ${question.beadId} · Q${question.number} · `;
  const found: Extract<AskProof, {kind: 'found'}>[] = [];
  const near: string[] = [];
  const searched: string[] = [];
  for (const sessionId of input.sessionIds) {
    for (const file of listed.files) {
      if (file.sessionId !== sessionId) continue;
      searched.push(file.path);
      const calls = readFiltered(file.path, ['thread ask ']);
      if (calls.kind === 'unreadable') {
        return {kind: 'refused', reason: calls.reason};
      }
      const uses = new Map<string, {at: number; line: number}>();
      for (const {line, record} of calls.lines) {
        if (record.type !== 'assistant' || record.isSidechain === true)
          continue;
        for (const block of contentBlocks(record) ?? []) {
          if (!isObject(block) || block.type !== 'tool_use') continue;
          if (block.name !== 'Bash' || typeof block.id !== 'string') continue;
          const command = isObject(block.input) ? block.input.command : null;
          if (typeof command !== 'string') continue;
          if (!command.includes(question.run)) continue;
          const problem = askCommandProblem(command, question.run);
          if (problem != null) {
            near.push(`${file.path} line ${line}: ${problem}`);
            continue;
          }
          if (record.cwd !== cwdReal) {
            near.push(
              `${file.path} line ${line}: it ran in ${JSON.stringify(record.cwd)}, not in ${cwdReal}`,
            );
            continue;
          }
          const at = parseInstant(
            typeof record.timestamp === 'string' ? record.timestamp : null,
          );
          if (at == null) {
            return {
              kind: 'refused',
              reason: `${file.path} line ${line} has no readable timestamp`,
            };
          }
          if (!uses.has(block.id)) uses.set(block.id, {at, line});
        }
      }
      if (uses.size === 0) continue;
      const results = readFiltered(file.path, [...uses.keys()]);
      if (results.kind === 'unreadable') {
        return {kind: 'refused', reason: results.reason};
      }
      const matched = new Set<string>();
      for (const {line, record} of results.lines) {
        if (record.type !== 'user' || record.isSidechain === true) continue;
        for (const block of contentBlocks(record) ?? []) {
          if (!isObject(block) || block.type !== 'tool_result') continue;
          const id = block.tool_use_id;
          if (typeof id !== 'string' || matched.has(id)) continue;
          const use = uses.get(id);
          if (use == null || block.is_error === true) continue;
          const first = toolResultText(block.content).split('\n')[0] ?? '';
          if (!first.startsWith(wanted)) continue;
          matched.add(id);
          found.push({
            at: use.at,
            kind: 'found',
            line: use.line,
            path: file.path,
            resultLine: line,
            sessionId,
          });
        }
      }
    }
  }
  const [only] = found;
  if (only != null && found.length === 1) return only;
  if (found.length > 1) {
    return {
      kind: 'refused',
      reason: `${found.length} thread ask calls claim to have filed ${question.beadId}, so which one asked is unknown`,
    };
  }
  const where =
    searched.length === 0
      ? `no transcript of session ${input.sessionIds.join(' or ')} is under ${root}`
      : `searched ${searched.join(', ')}`;
  return {
    kind: 'refused',
    reason: `no thread ask --approve --run call in this session's transcript filed ${question.beadId} (Q${question.number}) for this command in ${cwdReal}: ${where}${near.length > 0 ? `; near misses: ${near.join('; ')}` : ''}`,
  };
}

// ---------------------------------------------------------------------------
// Check 4: the approval proof
// ---------------------------------------------------------------------------

/** A whole pasted block, opening tag to its closing tag. */
const PASTED_BLOCK =
  /<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content\b[^>]*>/g;
const PASTED_TAG = /<\/?pasted_content\b/;

/**
 * What Justin typed in one record, for check 4: every pasted block removed
 * whole (stripHarnessNoise keeps pasted text, and pasted text is not his
 * typing), then the harness noise. `malformed` when a pasted tag is left
 * without its pair: what is his and what was pasted cannot be told apart.
 */
export function typedText(
  raw: string,
): {kind: 'malformed'} | {kind: 'text'; text: string} {
  const unpasted = raw.replace(PASTED_BLOCK, '');
  if (PASTED_TAG.test(unpasted)) return {kind: 'malformed'};
  return {kind: 'text', text: stripHarnessNoise(unpasted)};
}

const APPROVAL_WORDS = '(?:approved|approve|go ahead|yes|go)';
const ANY_QUESTION_ID = '(?:Q|BD)[1-9][0-9]*\\b';

/** What one record's text says about question `number`. */
export type MentionVerdict =
  /** It never names the id. */
  | {kind: 'none'}
  /** It names the id, and only in the strict approval form. */
  | {kind: 'plainYes'}
  /** It names the id at least once outside the strict form. */
  | {kind: 'notPlainYes'};

/**
 * D3 check 4's strict form, for every mention of `Q<number>` (or the old
 * `BD<number>`, any case) in `text`. A mention is a word-boundary match. Each
 * must stand at the start of the text or after whitespace or one of `. , ;`,
 * then an optional `:` or `,`, spaces, one of yes, approve, approved, go, go
 * ahead (any case), then the end of the text, the end of a line, one of
 * `. , ; !`, or spaces and another question id. Anything else is
 * `notPlainYes`: free text is never interpreted.
 */
export function approvalMentions(text: string, number: number): MentionVerdict {
  const id = `(?:Q|BD)${number}`;
  const mention = new RegExp(`\\b${id}\\b`, 'gi');
  const strict = new RegExp(
    `^${id}[:,]?[ \\t]+${APPROVAL_WORDS}(?:$|\\r?\\n|[.,;!]|[ \\t]+${ANY_QUESTION_ID})`,
    'i',
  );
  let seen = false;
  for (const match of text.matchAll(mention)) {
    seen = true;
    const at = match.index;
    const before = at === 0 ? '' : text.charAt(at - 1);
    if (before !== '' && !/[\s.,;]/.test(before)) return {kind: 'notPlainYes'};
    if (!strict.test(text.slice(at))) return {kind: 'notPlainYes'};
  }
  return seen ? {kind: 'plainYes'} : {kind: 'none'};
}

export type ApprovalProof =
  | {
      at: number;
      kind: 'found';
      line: number;
      path: string;
      /** The session whose transcript holds it (the file's name). */
      sessionId: string;
      text: string;
    }
  | {kind: 'refused'; reason: string};

/** A user record Justin typed, by the fields of D3 check 4 (not its position). */
function isTypedPrompt(record: Record<string, unknown>): boolean {
  if (record.type !== 'user') return false;
  const message = record.message;
  if (!isObject(message) || message.role !== 'user') return false;
  if (!isObject(record.origin) || record.origin.kind !== 'human') return false;
  if (record.promptSource !== 'typed' && record.promptSource !== 'queued') {
    return false;
  }
  if (record.isMeta === true || record.isSidechain === true) return false;
  if (record.toolUseResult !== undefined) return false;
  const blocks = contentBlocks(record) ?? [];
  return !blocks.some(
    (block) => isObject(block) && block.type === 'tool_result',
  );
}

function isHumanOrigin(record: Record<string, unknown>): boolean {
  return (
    record.type === 'user' &&
    isObject(record.origin) &&
    record.origin.kind === 'human'
  );
}

/**
 * D3 check 4: Justin's plain yes for `Q<number>`, typed after `after` (the
 * ask's time) in any main transcript under `root`. Only files modified at or
 * after `after` are read. Of the records he typed (isTypedPrompt) that are
 * not the first human-origin record of their file (a spawn or handoff kickoff
 * has the same fields as his typing) and that name the id, the LATEST
 * decides, and every mention in it must be a plain yes.
 */
export function findApprovalProof(input: {
  after: number;
  number: number;
  root: string;
}): ApprovalProof {
  const {after, number, root} = input;
  const listed = mainTranscripts(root);
  if (listed.kind === 'unreadable') {
    return {
      kind: 'refused',
      reason: `the transcripts could not be listed: ${listed.reason}`,
    };
  }
  const named = new RegExp(`\\b(?:Q|BD)${number}\\b`, 'i');
  interface Candidate {
    at: number;
    line: number;
    path: string;
    sessionId: string;
    text: string;
    verdict: MentionVerdict;
  }
  const candidates: Candidate[] = [];
  for (const file of listed.files) {
    let modified: number;
    try {
      modified = statSync(file.path).mtimeMs;
    } catch (error) {
      return {
        kind: 'refused',
        reason: `${file.path}: ${errorText(error)}`,
      };
    }
    if (modified < after) continue;
    const read = readFiltered(file.path, ['"human"']);
    if (read.kind === 'unreadable')
      return {kind: 'refused', reason: read.reason};
    let firstHuman = true;
    for (const {line, record} of read.lines) {
      if (!isHumanOrigin(record)) continue;
      const isFirst = firstHuman;
      firstHuman = false;
      if (isFirst || !isTypedPrompt(record)) continue;
      const raw = messageText(record) ?? '';
      if (!named.test(raw)) continue;
      const typed = typedText(raw);
      const at = parseInstant(
        typeof record.timestamp === 'string' ? record.timestamp : null,
      );
      if (at == null) {
        return {
          kind: 'refused',
          reason: `${file.path} line ${line} names Q${number} and has no readable timestamp, so whether it came after the question cannot be told`,
        };
      }
      if (at <= after) continue;
      const verdict: MentionVerdict =
        typed.kind === 'malformed'
          ? {kind: 'notPlainYes'}
          : approvalMentions(typed.text, number);
      if (verdict.kind === 'none') continue;
      candidates.push({
        at,
        line,
        path: file.path,
        sessionId: file.sessionId,
        text: typed.kind === 'text' ? typed.text : raw,
        verdict,
      });
    }
  }
  if (candidates.length === 0) {
    return {
      kind: 'refused',
      reason: `no message Justin typed after the question was asked names Q${number} (read every transcript under ${root} modified since then)`,
    };
  }
  const latestAt = Math.max(...candidates.map((c) => c.at));
  const latest = candidates.filter((c) => c.at === latestAt);
  const notPlain = latest.find((c) => c.verdict.kind !== 'plainYes');
  if (notPlain != null) {
    return {
      kind: 'refused',
      reason: `Justin's latest message naming Q${number} is not a plain yes (${notPlain.path} line ${notPlain.line}: ${JSON.stringify(notPlain.text.slice(0, 120))})`,
    };
  }
  const [winner] = latest;
  if (winner == null) {
    return {kind: 'refused', reason: 'no approval was found'};
  }
  return {
    at: winner.at,
    kind: 'found',
    line: winner.line,
    path: winner.path,
    sessionId: winner.sessionId,
    text: winner.text,
  };
}
