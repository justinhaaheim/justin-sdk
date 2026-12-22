/**
 * Which questions ask Justin to approve a change that exists and can be read
 * (home-base-5igc3.127.3): the pure matcher behind `thread ask`'s change check.
 *
 * Every question here is made up. The real ones are replayed by home-base
 * `bun run replay:change-check`, which holds ids only: this package is copied
 * to a GitHub repo at every publish.
 */

import {describe, expect, test} from 'bun:test';

import {
  carriesChange,
  type ChangeAsk,
  changeAskedFor,
} from '../src/thread/ask-change-check';

const MERGE = 'May I merge the lantern branch into main?';

function asks(
  question: string,
  extra: Partial<Parameters<typeof changeAskedFor>[0]> = {},
): ChangeAsk | null {
  return changeAskedFor({context: [], form: 'approve', question, ...extra});
}

describe('a change that exists and can be read', () => {
  const caught: [string, ChangeAsk][] = [
    [MERGE, 'merge'],
    ['Merge the lantern branch into garden main now?', 'merge'],
    ["Merge today's lantern branch into main?", 'merge'],
    ['OK to merge lantern-menu into main?', 'merge'],
    ['May I land the small fix that keeps the shed door shut?', 'merge'],
    ['Approve merging the lantern branch?', 'merge'],
    ['Should I merge this pull request, or wait for tomorrow?', 'merge'],
    ['The lantern work is done: may I merge it to main?', 'merge'],
    ['May I leave this worktree to merge the lantern menu into main?', 'merge'],
    ['Can the lantern branch be merged into main?', 'merge'],
    ['Is this fix ready to land?', 'merge'],
    ['May I put the new shed rule live?', 'wording'],
    [
      'May I put the new rule on when lanterns are lit live, with its skill edits?',
      'wording',
    ],
    ['Can the reworded rule go live now?', 'wording'],
    ['Use the drafted wording for the shed rule?', 'wording'],
    ['May I apply the proposed edits to the watering guide?', 'wording'],
    ['Approve the new wording of the shed rule?', 'wording'],
    ['Do you approve this diff?', 'wording'],
    ['Ship the lantern menu as drafted?', 'asDrafted'],
    ['May I apply the shed settings as proposed?', 'asDrafted'],
    ['Replace the watering section as drafted?', 'asDrafted'],
    ['May I add the proposed README lines for the lantern switch?', 'addText'],
    ['Add these three lines to the shed guide?', 'addText'],
  ];
  test.each(caught)('%s', (question, change) => {
    expect(asks(question)).toBe(change);
  });

  test('whatever the form, except do: his own hands', () => {
    expect(asks(MERGE, {form: 'pick'})).toBe('merge');
    expect(asks(MERGE, {form: 'answer'})).toBe('merge');
    expect(asks(MERGE, {form: 'do'})).toBeNull();
  });
});

describe('everything else is let through', () => {
  const free: string[] = [
    // Approvals of things with no diff.
    'Close the twelve idle lantern tabs?',
    'Start a session to rebuild the garden shed?',
    'Start a session that merges the lantern branch into main?',
    'Delete the old shed photos and their merged branches?',
    'May I spend $20 on lantern oil?',
    'Switch on the lantern check in every repo?',
    'Install the new lantern build on your phone?',
    'Approve a sweep that adds the lantern rule to six repos?',
    'Approve the lantern plan?',
    // Work that does not exist yet.
    'Build the lantern menu as designed?',
    'Build the shed quota as proposed, with these numbers?',
    'Should I also write a rule about lanterns?',
    'May I build the lantern menu and merge it into main?',
    'May I add a line about lanterns to the shed guide?',
    'Change the watering day as proposed?',
    'May I merge the lantern branch once it is finished?',
    // Asks him to choose or explain, or offers a real second choice.
    'Which of the drafted lantern rules may land?',
    'How should I merge the lantern branch into main?',
    'Which is next: merge the lantern branch, paint the shed, sweep?',
    'Merge the lantern branch into main, or open a new one?',
    // The words, but not the act.
    'Merge conflict in the lantern branch: keep your side?',
    'May I merge the two seed lists?',
    'May I merge main into the lantern branch?',
    'May I land the fix on a new branch?',
    'Should the shed photos live on the drive?',
    'May I put the new photos on the live site?',
    // A permission for every time shows no one change.
    'May I merge tested lantern changes without asking each time?',
    'May I merge the lantern branch into main whenever it is green?',
    'May I merge finished branches to main?',
  ];
  test.each(free)('%s', (question) => {
    expect(asks(question)).toBeNull();
  });

  test('a context line can stop it from firing, never make it fire', () => {
    expect(asks(MERGE, {context: ['It adds a menu, tested.']})).toBe('merge');
    for (const line of [
      'The change is not written yet.',
      'I merge it once it is built.',
      'There is no diff to show.',
    ]) {
      expect(asks(MERGE, {context: [line]})).toBeNull();
    }
    expect(
      asks('Which colour is it?', {context: [MERGE, 'Ship it as drafted?']}),
    ).toBeNull();
  });
});

test('a question names its change by a change line, a document line or a command', () => {
  const change =
    'Change: /tmp/garden lantern 111111111111..222222222222 (1 commit, 1 file, +2 -1)';
  expect(carriesChange({context: ['It is built.', change]})).toBe(true);
  expect(carriesChange({context: ['Document: /tmp/garden/rule.md']})).toBe(
    true,
  );
  expect(carriesChange({context: [], run: 'bun run lantern'})).toBe(true);
  expect(carriesChange({context: ['The change: a menu.']})).toBe(false);
});
