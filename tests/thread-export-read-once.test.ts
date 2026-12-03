/**
 * home-base-qzftf.24.1: one inbox load reads each beads export once. Several
 * `.beads/` directories can share one export (a worktree whose br uses its
 * primary checkout's DB), and the export index used to be memoized per
 * directory, so home-base's 18 MB export was read and parsed once for each of
 * them: 4 times per load on 2026-12-02. `readExportIndexAt` now keys the memo
 * by the export's path alone and builds each directory's index from the one
 * parse.
 *
 * The reads are counted by the memo's own counter (`fileMemoStats().reads`,
 * incremented only when `readStableBytes` reads the file), and checked against
 * the uncached reader (`indexExport(readBeadsExport…)`'s path, with the knob
 * off), which reads on every call.
 *
 * NEGATIVE CONTROLS (2026-12-02, home-base-qzftf.24.1):
 *  - The memo keyed by directory again (`beadsDir` passed as the memo's
 *    variant in readExportIndexAt): "two directories that share one export read
 *    it once" failed at `expect(read).toBe(1)` (Received: 4, one read per
 *    directory), and so did "a change to the export is read again"
 *    (Received: 2); restored, both passed.
 *  - The per-directory indexes kept by path, not by the parsed object (a Map
 *    keyed by `path` in place of the WeakMap): "a change to the export is read
 *    again" failed (the second directory's index still held the old title);
 *    restored, it passed.
 */
import {afterAll, beforeEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {
  FILE_MEMO_KNOB,
  fileMemoStats,
  resetFileMemo,
} from '../src/thread/file-memo';
import {
  type ExportIndexRead,
  indexExport,
  readExportIndexAt,
} from '../src/thread/session-tree';

const MARKER = '[TEST_DATA_DELETABLE 5c1f0d8e-3b6a-4f2e-9d47-2a8e61b0c9f3 ]';
const root = mkdtempSync(join(tmpdir(), 'export-read-once-test-'));
const savedKnob = process.env[FILE_MEMO_KNOB];

afterAll(() => {
  rmSync(root, {force: true, recursive: true});
  if (savedKnob == null) delete process.env[FILE_MEMO_KNOB];
  else process.env[FILE_MEMO_KNOB] = savedKnob;
});

beforeEach(() => {
  delete process.env[FILE_MEMO_KNOB];
  resetFileMemo();
});

function line(id: string, title: string, deps: string[] = []): string {
  return JSON.stringify({
    created_at: '2026-11-01T00:00:00Z',
    dependencies: deps.map((parent) => ({
      depends_on_id: parent,
      issue_id: id,
      type: 'parent-child',
    })),
    description: `about ${id} ${MARKER}`,
    id,
    issue_type: 'task',
    labels: ['sid:11111111-2222-3333-4444-555555555555'],
    priority: 2,
    status: 'open',
    title: `${title} ${MARKER}`,
    updated_at: '2026-11-02T00:00:00Z',
  });
}

/** A primary's export, the way three of home-base's worktrees share it. */
function writeExport(title: string): {
  path: string;
  primary: string;
  worktrees: string[];
} {
  const repo = mkdtempSync(join(root, 'repo-'));
  const primary = join(repo, '.beads');
  const path = join(repo, 'issues.jsonl');
  writeFileSync(
    path,
    [line('hb-1', title), line('hb-2', 'child', ['hb-1']), 'not json', ''].join(
      '\n',
    ),
  );
  const worktrees = ['one', 'two', 'three'].map((name) =>
    join(repo, '.claude', 'worktrees', name, '.beads'),
  );
  return {path, primary, worktrees};
}

function titleOf(read: ExportIndexRead, id: string): string | null {
  if (read.kind !== 'read') return null;
  return read.index.byId.get(id)?.[0]?.issue.title ?? null;
}

/** The index as JSON, Maps spread, so two indexes compare by value. */
function asJson(read: ExportIndexRead): string {
  if (read.kind !== 'read') return JSON.stringify(read);
  const {byId, byLabel, byParent, ...rest} = read.index;
  return JSON.stringify({
    ...rest,
    byId: [...byId.entries()],
    byLabel: [...byLabel.entries()],
    byParent: [...byParent.entries()],
  });
}

describe('a beads export shared by several .beads directories', () => {
  test('two directories that share one export read it once', () => {
    const {path, primary, worktrees} = writeExport('first');
    const dirs = [primary, ...worktrees];
    const before = fileMemoStats();
    const reads = dirs.map((dir) => readExportIndexAt(path, dir));
    const read = fileMemoStats().reads - before.reads;
    expect(read).toBe(1);
    // Asking again reads nothing and gives the same index objects.
    const again = dirs.map((dir) => readExportIndexAt(path, dir));
    expect(fileMemoStats().reads - before.reads).toBe(1);
    expect(again).toHaveLength(reads.length);
    for (const [at, index] of again.entries()) {
      expect(index === reads[at]).toBe(true);
    }
  });

  test('each directory gets the index the uncached reader builds for it', () => {
    const {path, primary, worktrees} = writeExport('first');
    for (const dir of [primary, ...worktrees, primary]) {
      const shared = readExportIndexAt(path, dir);
      process.env[FILE_MEMO_KNOB] = 'off';
      const uncached = readExportIndexAt(path, dir);
      delete process.env[FILE_MEMO_KNOB];
      expect(asJson(shared)).toBe(asJson(uncached));
      expect(shared.kind === 'read' && shared.index.beadsDir).toBe(dir);
      const child = shared.kind === 'read' ? shared.index.byId.get('hb-2') : [];
      expect(child?.[0]?.issue.beadsDir).toBe(dir);
      expect(child?.[0]?.issue.parentIds).toEqual(['hb-1']);
      // The line that is not JSON stays a named problem for every directory.
      expect(shared.kind === 'read' && shared.index.unparsed.length).toBe(1);
    }
  });

  test('a change to the export is read again, for every directory', () => {
    const {path, primary, worktrees} = writeExport('first');
    const [one] = worktrees;
    expect(titleOf(readExportIndexAt(path, primary), 'hb-1')).toContain(
      'first',
    );
    expect(titleOf(readExportIndexAt(path, one ?? ''), 'hb-1')).toContain(
      'first',
    );
    const before = fileMemoStats();
    writeFileSync(path, line('hb-1', 'changed and longer'));
    expect(titleOf(readExportIndexAt(path, one ?? ''), 'hb-1')).toContain(
      'changed and longer',
    );
    expect(titleOf(readExportIndexAt(path, primary), 'hb-1')).toContain(
      'changed and longer',
    );
    expect(fileMemoStats().reads - before.reads).toBe(1);
  });

  test(`${FILE_MEMO_KNOB}=off reads the file on every call, as before`, () => {
    const {path, primary, worktrees} = writeExport('first');
    process.env[FILE_MEMO_KNOB] = 'off';
    const before = fileMemoStats();
    for (const dir of [primary, ...worktrees]) {
      expect(titleOf(readExportIndexAt(path, dir), 'hb-1')).toContain('first');
    }
    // The memo did nothing: every read was the uncached reader's own.
    expect(fileMemoStats()).toEqual(before);
  });

  test('an export that cannot be read is a failure for every directory, never cached', () => {
    const {path, primary, worktrees} = writeExport('first');
    const missing = `${path}.gone`;
    for (const dir of [primary, ...worktrees]) {
      const read = readExportIndexAt(missing, dir);
      expect(read.kind).toBe('failed');
      expect(asJson(read)).toBe(
        asJson(
          indexExport(
            {
              kind: 'failed',
              path: missing,
              reason: `${missing} does not exist`,
            },
            dir,
          ),
        ),
      );
    }
    writeFileSync(missing, line('hb-1', 'now there'));
    expect(titleOf(readExportIndexAt(missing, primary), 'hb-1')).toContain(
      'now there',
    );
  });
});
