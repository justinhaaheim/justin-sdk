/**
 * home-base-zoaly: the one focus command (D1), each named question's Its tab
 * line (D2), and focus's refusal text when the tab could not be looked up (D5).
 */

import type {MessageQuestionItem} from '../src/thread/message-questions';
import type {TreeIssue} from '../src/thread/session-tree';

import {describe, expect, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {join} from 'path';

import {focusText} from '../src/thread/focus';
import {focusCommandOf, resolveFocusRoot} from '../src/thread/focus-command';
import {itsTabs} from '../src/thread/part-one';
import {git, initRepo} from './git-fixtures';
import {createSandbox} from './sandbox';

const ROOT = {kind: 'found' as const, root: '/Users/x/Dev/home base'};

function question(
  id: string,
  session: Extract<MessageQuestionItem, {kind: 'question'}>['session'],
): MessageQuestionItem {
  return {
    issue: {id, labels: [], title: id} as unknown as TreeIssue,
    kind: 'question',
    repo: 'audio-journal-1',
    session,
    shortId: 'Q382',
    state: {kind: 'open'},
  };
}

describe('D1: the focus command', () => {
  test('pinned to a checked root, quoted as one word; bare with where to run it otherwise', () => {
    expect(focusCommandOf('hb-1', ROOT)).toEqual({
      caveat: null,
      command:
        "bun run --cwd '/Users/x/Dev/home base' justin-sdk thread focus hb-1",
    });
    expect(
      focusCommandOf('hb-1', {kind: 'notFound', reason: 'no git'}),
    ).toEqual({
      caveat: 'run it in a repo with justin-sdk installed: no git',
      command: 'bun run justin-sdk thread focus hb-1',
    });
  });

  test('resolveFocusRoot names the primary checkout from a worktree, only when it holds the SDK bin', () => {
    const box = createSandbox();
    try {
      const repo = initRepo(box, 'Dev/r', {'README.md': '# r\n'});
      const wt = join(repo, '.claude', 'worktrees', 'w');
      git(repo, ['worktree', 'add', '-q', '-b', 'w', wt]);
      // No bin: never a path that was not checked.
      const none = resolveFocusRoot(wt);
      expect(none.kind).toBe('notFound');
      mkdirSync(join(repo, 'node_modules', '.bin'), {recursive: true});
      writeFileSync(join(repo, 'node_modules', '.bin', 'justin-sdk'), '');
      expect(resolveFocusRoot(wt)).toEqual({kind: 'found', root: repo});
    } finally {
      box.cleanup();
    }
  });
});

describe('D2: each named question gets an Its tab line', () => {
  // A session bead carries both, as sessionBeadLabels writes them.
  const sessionParent = {
    id: 'voice-recorder-7fkr',
    labels: ['session', 'sid:2c0d0000-1111-4222-8333-000000000001'],
    title: 'Midgar',
  };

  test("another session's question gets its focus command; the own session's none", () => {
    const tabs = itsTabs(
      [
        question('q-other', sessionParent),
        question('q-own', {
          id: 'hb-own',
          labels: ['session', 'sid:x'],
          title: 'own',
        }),
      ],
      'hb-own',
      ROOT,
    );
    expect(tabs.get('q-other')).toEqual({
      caveat: null,
      command:
        "bun run --cwd '/Users/x/Dev/home base' justin-sdk thread focus voice-recorder-7fkr",
      kind: 'command',
    });
    // D3: the report's own session is covered by its Pane line.
    expect(tabs.has('q-own')).toBe(false);
  });

  test('a parent without a sid: label, an unread parent, and no parent each say why', () => {
    const tabs = itsTabs(
      [
        question('q-request', {id: 'hb-req', labels: ['request'], title: 'r'}),
        question('q-unread', {id: 'hb-gone', title: null}),
        question('q-none', null),
      ],
      'hb-own',
      ROOT,
    );
    expect(tabs.get('q-request')).toEqual({
      kind: 'notKnown',
      why: 'it was filed under hb-req, which is not a session bead',
    });
    expect(tabs.get('q-unread')).toEqual({
      kind: 'notKnown',
      why: 'the bead it was filed under, hb-gone, could not be read, so whether it is a session is not known',
    });
    expect(tabs.get('q-none')).toEqual({
      kind: 'notKnown',
      why: 'it was filed under no bead, so its session is not known',
    });
  });

  test('a request carries a sid: label but is not a session bead; a session bead without sid: says so', () => {
    const tabs = itsTabs(
      [
        question('q-old-shape', {
          id: 'hb-request',
          labels: ['request', 'sid:2c0d0000-1111-4222-8333-000000000001'],
          title: 'a request',
        }),
        question('q-no-sid', {id: 'hb-s', labels: ['session'], title: 's'}),
      ],
      'hb-own',
      ROOT,
    );
    expect(tabs.get('q-old-shape')).toEqual({
      kind: 'notKnown',
      why: 'it was filed under hb-request, which is not a session bead',
    });
    expect(tabs.get('q-no-sid')).toEqual({
      kind: 'notKnown',
      why: 'its session bead hb-s has no sid: label, so its session is not known',
    });
  });
});

describe('D5: the refusal text says where to run it, and offers no resume, when the tab could not be looked up', () => {
  const refused = (code: 'paneLookupFailed' | 'paneNone' | 'paneUnknown') =>
    focusText({
      chain: [],
      code,
      head: {
        beadId: 'hb-1',
        checkout: '/Users/x/Dev/hb',
        sessionId: 's-1',
        title: 'T',
      },
      kind: 'refused',
      notes: [],
      reason: 'ps refused: Operation not permitted',
      resume: 'cd /Users/x/Dev/hb && claude --resume s-1',
      target: 'hb-1',
    } as Parameters<typeof focusText>[0]);

  test('unknown and lookup failed: no resume line; none keeps it', () => {
    for (const code of ['paneUnknown', 'paneLookupFailed'] as const) {
      const text = refused(code);
      expect(text).not.toContain('Resume it instead');
      expect(text).toContain(
        'Run this command in a cmux tab, or type it with ! in Claude Code',
      );
    }
    const none = refused('paneNone');
    expect(none).toContain(
      'Resume it instead: cd /Users/x/Dev/hb && claude --resume s-1',
    );
    expect(none).not.toContain('Run this command in a cmux tab');
  });
});
