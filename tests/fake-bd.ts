/**
 * A stateful fake `bd`, for the write-path tests that need bd to FAIL PARTWAY
 * (home-base-p1uj.6 F1).
 *
 * The real adapter shells out to `bun run bd` in a workspace directory, so the
 * cheapest honest fake is a real workspace whose `bd` script is this file.
 * Nothing is mocked at the module boundary: `writeReportToBd` runs unmodified,
 * spawns a real subprocess, and parses real stdout. That matters here, because
 * the bug under test is about what bd LEAVES BEHIND when it dies mid-sequence —
 * a thing a stubbed adapter cannot reproduce.
 *
 * It implements only the commands this SDK issues, and it is deliberately
 * strict: an unrecognised command exits non-zero rather than returning
 * something plausible.
 */

import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

export interface FakeIssue {
  closeReason?: string;
  /**
   * Printed as `created_at` when set (home-base-zati3.2: the merge keeper rule
   * orders by it). Absent = the key is absent, as every older test expects.
   */
  createdAt?: string;
  description?: string;
  id: string;
  metadata?: Record<string, unknown>;
  notes?: string;
  parent?: string | null;
  status: string;
  title: string;
  type: string;
}

export interface FakeComment {
  id: string;
  text: string;
}

export interface FakeState {
  /** How many `create -t ask` calls have been made. Reset to retry a run. */
  askCreates?: number;
  /** Every comment written, in order. */
  comments?: FakeComment[];
  /**
   * Another writer that creates a thread bead RIGHT AFTER the next whole-type
   * `list -t thread` (one with no `--metadata-field`): that list prints the
   * rows from before, then this issue is added and the field cleared
   * (home-base-zati3.1). It is the 2026-11-21 race, made deterministic: a
   * capture child created th-sa8a after backfill's one listing and before
   * backfill's create. Null or absent = no such writer.
   */
  createAfterThreadList?: FakeIssue | null;
  /**
   * Mutate, print the id, THEN die in auto-export (home-base-p1uj.10). The
   * stderr is the measured one from bd 1.1.0 under the Claude Code sandbox.
   */
  exportFails?: boolean;
  /**
   * After every mutation, write `.beads/issues.jsonl` from the issues, one
   * `bd show`-shaped record per line — the fake's stand-in for real bd's
   * auto-export. Opt-in (k0b8n.19 D-E): only a test that commits the threads
   * repo needs it, and every older test keeps the fake exactly as it was.
   */
  exportJsonl?: boolean;
  /** Fail the Nth `create -t ask` of each run (1-based). 0 = never fail. */
  failAskCreateAt: number;
  /** Fail `comments add` for this bead id. Null = never fail. */
  failCommentAddFor?: string | null;
  /**
   * Fail `update <this id> --metadata …` before it writes anything
   * (home-base-zati3.2: a merge whose close landed and whose detach did not).
   * Absent or null = never fail.
   */
  failMetadataUpdateFor?: string | null;
  /**
   * Fail every `create -t thread` before it writes anything, the way a locked
   * database does (home-base-zati3.1: the capture lock must not outlive a
   * failed create). Absent or false = never fail.
   */
  failThreadCreate?: boolean;
  /**
   * Fail ONLY the `list -t thread --metadata-field sessionId=<this>` lookup
   * (home-base-k0b8n.5). Narrow on purpose: "the predecessor lookup failed" and
   * "bd is down" are different facts, and a fake that could only produce the
   * second could not exercise the first at all.
   */
  failThreadLookupFor?: string | null;
  issues: FakeIssue[];
  /** Every command line the SDK issued, in order. */
  log: string[];
  nextId: number;
}

/** The script body written into the fake workspace. Kept as source, not a build artefact. */
const SCRIPT = `
import {readFileSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

const statePath = process.env.FAKE_BD_STATE;
if (statePath == null) { console.error('FAKE_BD_STATE unset'); process.exit(1); }
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const argv = process.argv.slice(2);
state.log.push(argv.join(' '));

function save() { writeFileSync(statePath, JSON.stringify(state, null, 2)); }
function flag(name) {
  const i = argv.indexOf(name);
  return i === -1 ? null : argv[i + 1];
}
function metadataFrom() {
  const raw = flag('--metadata');
  if (raw == null || !raw.startsWith('@')) return {};
  return JSON.parse(readFileSync(raw.slice(1), 'utf8'));
}
function out(value) { process.stdout.write(JSON.stringify(value)); }
const EXPORT_STDERR = [
  'beads: auto-export warning: no Dolt remote configured.',
  'beads: .beads/issues.jsonl is an export, not cross-machine sync or source of truth.',
  "beads: repair: add a git origin, then run 'bd dolt remote add origin <git-remote-url>' and 'bd dolt push'.",
  "Error: auto-export: git add failed: exit status 128: fatal: Unable to create '/Users/jhaa/Dev/life/.git/index.lock': Operation not permitted",
  'error: "bd" exited with code 1',
].join('\\n');
// Every MUTATION ends here: the write has already happened, so an export
// failure exits non-zero with the id already on stdout.
function exportJsonl() {
  if (state.exportJsonl !== true) return;
  const path = join(dirname(statePath), '.beads', 'issues.jsonl');
  writeFileSync(path, state.issues.map((i) => JSON.stringify(shape(i))).join('\\n') + '\\n');
}
function finish() {
  save();
  exportJsonl();
  if (state.exportFails) { console.error(EXPORT_STDERR); process.exit(1); }
  process.exit(0);
}

const command = argv[0];

if (command === 'types') { process.stdout.write('thread ask docs question'); save(); process.exit(0); }

if (command === 'list') {
  const type = flag('-t');
  const parent = flag('--parent');
  const field = flag('--metadata-field');
  let rows = state.issues.filter((i) => type == null || i.type === type);
  if (parent != null) rows = rows.filter((i) => i.parent === parent);
  if (field != null) {
    const [key, value] = field.split('=');
    if (key === 'sessionId' && state.failThreadLookupFor === value) {
      save();
      console.error('error: could not open database: permission denied');
      process.exit(1);
    }
    rows = rows.filter((i) => String((i.metadata ?? {})[key]) === value);
  }
  if (!argv.includes('--all')) rows = rows.filter((i) => i.status !== 'closed');
  out(rows.map(shape));
  // The other writer lands AFTER the rows above were printed (createAfterThreadList).
  if (type === 'thread' && field == null && state.createAfterThreadList != null) {
    state.issues.push(state.createAfterThreadList);
    state.createAfterThreadList = null;
  }
  save(); process.exit(0);
}

if (command === 'show') {
  const found = state.issues.find((i) => i.id === argv[1]);
  out(found == null ? [] : [shape(found)]);
  save(); process.exit(0);
}

if (command === 'create') {
  const type = flag('-t');
  if (type === 'thread' && state.failThreadCreate === true) {
    save();
    console.error('error: database is locked');
    process.exit(1);
  }
  if (type === 'ask') {
    state.askCreates = (state.askCreates ?? 0) + 1;
    if (state.failAskCreateAt > 0 && state.askCreates === state.failAskCreateAt) {
      save();
      console.error('error: database is locked');
      process.exit(1);
    }
  }
  const parent = flag('--parent');
  const id = parent == null
    ? 'jl-t' + state.nextId++
    : parent + '.' + (state.issues.filter((i) => i.parent === parent).length + 1);
  state.issues.push({
    description: flag('-d') ?? '',
    id,
    metadata: metadataFrom(),
    notes: flag('--notes') ?? '',
    parent: parent ?? null,
    status: 'open',
    title: argv[1],
    type,
  });
  process.stdout.write(id);
  finish();
}

if (command === 'update') {
  const found = state.issues.find((i) => i.id === argv[1]);
  if (found == null) { console.error('no such issue'); process.exit(1); }
  if (argv.includes('--metadata') && state.failMetadataUpdateFor === found.id) {
    save();
    console.error('error: database is locked');
    process.exit(1);
  }
  if (flag('--title') != null) found.title = flag('--title');
  if (flag('-d') != null) found.description = flag('-d');
  if (flag('--notes') != null) found.notes = flag('--notes');
  if (flag('-s') != null) found.status = flag('-s');
  // RE-PARENT, mirroring real bd 1.1.0 (measured 2026-09-14 in a throwaway
  // workspace): the parent changes, the ID DOES NOT, and metadata is untouched.
  if (flag('--parent') != null) found.parent = flag('--parent');
  if (argv.includes('--metadata')) {
    found.metadata = {...(found.metadata ?? {}), ...metadataFrom()};
  }
  finish();
}

if (command === 'comments') {
  if (argv[1] === 'add') {
    const id = argv[2];
    if (state.failCommentAddFor === id) {
      save();
      console.error('error: database is locked');
      process.exit(1);
    }
    state.comments = state.comments ?? [];
    state.comments.push({id, text: argv[3] ?? ''});
    finish();
  }
  const id = argv[1];
  out((state.comments ?? []).filter((c) => c.id === id).map((c) => ({author: 'jhaa', created_at: '2026-09-12T12:00:00Z', text: c.text})));
  save(); process.exit(0);
}

if (command === 'close') {
  const found = state.issues.find((i) => i.id === argv[1]);
  if (found == null) { console.error('no such issue'); process.exit(1); }
  found.status = 'closed';
  found.closeReason = flag('--reason') ?? '';
  finish();
}

function shape(i) {
  return {
    ...(i.createdAt == null ? {} : {created_at: i.createdAt}),
    close_reason: i.closeReason ?? null,
    description: i.description ?? '',
    id: i.id,
    issue_type: i.type,
    metadata: i.metadata ?? {},
    notes: i.notes ?? '',
    parent: i.parent ?? null,
    status: i.status,
    title: i.title,
  };
}

console.error('fake bd: unsupported command ' + argv.join(' '));
process.exit(1);
`;

export interface FakeBd {
  cleanup: () => void;
  dir: string;
  env: Record<string, string | undefined>;
  read: () => FakeState;
  write: (state: FakeState) => void;
}

/**
 * Build a throwaway workspace whose `bun run bd` is the fake.
 *
 * `failCommentAddFor` fails `comments add` for ONE bead id, which is how the
 * answer walk's "a write failed, keep going" path is exercised: the failure has
 * to land on a specific ask, mid-walk, with asks after it still to come.
 */
export function createFakeBd(
  failAskCreateAt = 0,
  failCommentAddFor: string | null = null,
  exportFails = false,
): FakeBd {
  const dir = mkdtempSync(join(tmpdir(), 'fake-bd-'));
  const script = join(dir, 'bd.ts');
  const statePath = join(dir, 'state.json');
  // A REAL beads workspace has a `.beads` directory, and since F9 the commands
  // probe for it instead of creating it — a fake workspace without one now
  // (correctly) reports "life beads dir missing" and never reaches bd at all.
  mkdirSync(join(dir, '.beads'), {recursive: true});
  writeFileSync(script, SCRIPT);
  // NO `bd` script (home-base-ejsq2.3 part D). The adapter still spawns a real
  // `bun run bd` here; with no script of that name, bun runs `bd.ts` in that
  // same process. A `bd` script made bun start a shell and a SECOND bun for
  // every call: 105 ms a call against about 50 ms (measured 2026-11-14 at load
  // 20 to 35; each bun start costs about 50 ms there, its imports nothing).
  // Stdout and exit code are the same; stderr no longer carries bun's own
  // `$ bun …/bd.ts …` and `error: script "bd" exited with code N` lines. A test
  // that writes a `bd` script into package.json still gets that script: a
  // script wins over the file.
  writeFileSync(join(dir, 'package.json'), JSON.stringify({name: 'fake-life'}));
  const initial: FakeState = {
    comments: [],
    exportFails,
    failAskCreateAt,
    failCommentAddFor,
    failThreadLookupFor: null,
    issues: [],
    log: [],
    nextId: 1,
  };
  writeFileSync(statePath, JSON.stringify(initial, null, 2));
  return {
    cleanup: () => {
      // The OS reclaims $TMPDIR; leaving it costs nothing and keeps a failing
      // run's state inspectable.
    },
    dir,
    env: {...process.env, FAKE_BD_STATE: statePath},
    read: () => JSON.parse(readFileSync(statePath, 'utf8')) as FakeState,
    write: (state: FakeState) =>
      writeFileSync(statePath, JSON.stringify(state, null, 2)),
  };
}
