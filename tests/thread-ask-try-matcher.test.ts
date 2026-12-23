/**
 * Which questions `tryAskedFor` sends back (home-base-5igc3.139.1): one that
 * only asks Justin to try, test or judge finished work, and nothing else.
 *
 * Every question here is made up. The real ones are read at run time by
 * home-base `scripts/replay-try-check.ts` and never stored.
 *
 * In each group of stops, `BASE` with nothing added is caught, and every line
 * differs from a caught one by the one thing its group is about. So a rule that
 * is taken out makes its own test fail (`bun run test:try-check:controls`).
 */

import {describe, expect, test} from 'bun:test';

import {
  type TryAsk,
  tryAskedFor,
  type TryCheckInput,
} from '../src/thread/ask-try-check';

const BASE = 'Try the new lantern app on your iPhone';

function judged(
  question: string,
  extra: Partial<TryCheckInput> = {},
): TryAsk | null {
  return tryAskedFor({
    context: [],
    form: 'do',
    options: 0,
    priority: 0,
    question,
    ...extra,
  });
}

/** The lines that were caught, so that a failure names them. */
function caught(questions: readonly string[]): string[] {
  return questions.filter((question) => judged(question) != null);
}

function missed(questions: readonly string[]): string[] {
  return questions.filter((question) => judged(question) == null);
}

/** The context lines that did not stop `BASE`. */
function letThrough(context: readonly string[]): string[] {
  return context.filter((line) => judged(BASE, {context: [line]}) != null);
}

describe('caught: it only asks him to try finished work', () => {
  test('try or test it', () => {
    expect(
      missed([
        BASE,
        'Try the new lantern buttons and tell me what happened',
        'Please try out the redesigned garden page.',
        'Test the lantern app on your iPad with headphones',
        'On your iPhone, try the new wick widget',
        'Test the fix on your phone',
      ]),
    ).toEqual([]);
    expect(judged(BASE)).toBe('try');
    // What is added to it below is what stops it, not that something is added.
    expect(missed([`${BASE}, with the lamps lit`, `${BASE} and look`])).toEqual(
      [],
    );
  });

  test('turn it on and test it', () => {
    for (const question of [
      'Turn on lantern colours in Settings and test them against your garden plan',
      'Switch on the wick widget, then try it',
    ]) {
      expect(judged(question)).toBe('turnOnAndTest');
    }
  });

  test('open, install, read or check it, and say how it went', () => {
    for (const question of [
      'Open Lantern (Preview) once on your iPhone: does it open and show your lamps?',
      'Open Lantern (Preview) and wait a minute. Did it start responding?',
      'Install Lantern (Preview) 0.4 on your iPad and tell me it worked.',
      'Install the garden test build and try the lamps in each room',
      'Check the new wick report on the phone: is it whole, and did its picture arrive?',
      'Reopen the two garden plans in the new editor and tell me whether they still repeat a row',
      'Read the new lantern report and say whether it is readable',
      'On your iPhone, open the install link and tap Install. Does Lantern (Preview) open with your lamps still there?',
    ]) {
      expect([question, judged(question)]).toEqual([question, 'howItWent']);
    }
  });

  test('does the new one work?', () => {
    for (const question of [
      'Do the new lantern buttons work when you click them: Light, Dim and Snuff?',
      'Does the new wick widget open on your iPhone?',
      'Is the fixed garden page working for you?',
    ]) {
      expect(judged(question)).toBe('works');
    }
  });

  test('in the forms do, approve and answer, and only for a P0', () => {
    for (const form of ['do', 'approve', 'answer'] as const) {
      expect(judged(BASE, {form})).toBe('try');
    }
    for (const priority of [1, 2, 3, 4]) {
      expect(judged(BASE, {priority})).toBeNull();
    }
  });
});

describe('not caught: it is not finished work that he tries', () => {
  test('a thing that no session makes', () => {
    expect(
      caught([
        'Try the new cable on your iPhone',
        'Test the new router on your phone',
        'Does the new router work?',
        'Turn on the garden heating and test it',
      ]),
    ).toEqual([]);
  });

  test('a thing that nothing says is new, or a build', () => {
    expect(
      caught([
        'Try the lantern app',
        'Open the weather app: does it show rain?',
        'Check the garden page and tell me whether it is right',
        'Does the lantern app work?',
      ]),
    ).toEqual([]);
  });

  test('open, install or read it, with nothing about how it went', () => {
    expect(
      caught([
        'Install Lantern (Preview) 0.4 on your iPad',
        'Open the new lantern app and tell me what you see',
        'Read the new wick report',
        'Install the new lantern app, then tell me the lamp you want',
      ]),
    ).toEqual([]);
  });

  test('the ask is not the first thing in the line', () => {
    expect(
      caught([
        'When you are at the Mac, try the new lantern app',
        'Tell me when you can try the new lantern app',
        'Light the lamp and try the new lantern app',
        'May I ask you to try the new lantern app?',
      ]),
    ).toEqual([]);
  });

  test('a second sentence that asks or says something of its own', () => {
    expect(
      caught([
        `${BASE}. Is the red lamp yours?`,
        `${BASE}. The old one stays until Friday.`,
      ]),
    ).toEqual([]);
  });
});

describe('not caught: it must stay a stop', () => {
  test('a choice: a pick, or any question with options', () => {
    expect(judged(BASE, {form: 'pick', options: 2})).toBeNull();
    for (const form of ['do', 'approve', 'answer'] as const) {
      expect(judged(BASE, {form, options: 2})).toBeNull();
    }
  });

  test('a sign-in or a password', () => {
    expect(
      caught([
        `${BASE}, with your garden login`,
        `${BASE} after you sign in to the garden`,
        `${BASE} with the lamp password`,
      ]),
    ).toEqual([]);
  });

  test('an account, or a yes that he gives', () => {
    expect(
      caught([
        `${BASE} with your garden account`,
        `${BASE} and accept the garden terms`,
        `${BASE} and authorize the lamp`,
      ]),
    ).toEqual([]);
  });

  test('a macOS permission, or Always Allow', () => {
    expect(
      caught([
        `${BASE}, clicking Always Allow`,
        `${BASE} and click "Allow"`,
        `${BASE} and allow the lamp alert`,
        `${BASE} with the camera permission`,
        `${BASE}, with two macOS prompts`,
      ]),
    ).toEqual([]);
  });

  test('a device he must unlock', () => {
    expect(caught([`${BASE} with the screen unlocked`])).toEqual([]);
  });

  test('creating, deleting, restoring, moving, clearing or backing up', () => {
    expect(
      caught([
        `${BASE} and create a lamp`,
        `${BASE} and delete the old lamps`,
        `${BASE} with your restored lamps`,
        `${BASE} and clear the lamp list`,
        `${BASE} with your lamp backup`,
        `${BASE} and move the lamps to the shed`,
        `${BASE} and wipe the lamp list`,
      ]),
    ).toEqual([]);
  });

  test('paying', () => {
    expect(
      caught([
        `${BASE} for $5`,
        `${BASE} and buy a lamp`,
        `${BASE} and pay the lamp bill`,
      ]),
    ).toEqual([]);
  });

  test('set-up, or a setting to change', () => {
    expect(
      caught([
        `${BASE}, setting up the lamps first`,
        `${BASE} and enable the lamps`,
        `${BASE} and change the lamp colour`,
      ]),
    ).toEqual([]);
  });

  test('turning something on as set-up', () => {
    expect(
      caught([
        'Turn on the lantern tool',
        'Turn on the lantern tool, then send yourself a lamp',
        'Switch on lamp alerts and see whether they arrive',
        'Try the new lantern app with the lamps lit: turn them on first',
        'Turn on the lantern tool, switch on the lamps and test it',
      ]),
    ).toEqual([]);
  });

  test("Apple's software and settings", () => {
    expect(
      caught([
        'Install the new iOS update on your iPhone and tell me it worked',
        'Install the Xcode 30 build and tell me it worked',
        'Turn on Developer Mode in Settings and test it',
      ]),
    ).toEqual([]);
  });

  test('a page that other people see', () => {
    expect(caught(['Check the new App Store page: is it right?'])).toEqual([]);
  });

  test('merging or publishing', () => {
    expect(
      caught([
        `${BASE} and merge the lantern branch`,
        `${BASE} and publish it`,
        `${BASE} and push it to the garden`,
      ]),
    ).toEqual([]);
  });

  test('a command to run', () => {
    expect(
      caught([
        `${BASE} and run it once`,
        `${BASE}, rerunning nothing, from the terminal`,
        'Turn on the lantern tool and test the first run',
      ]),
    ).toEqual([]);
  });

  test('a choice in words', () => {
    expect(
      caught([
        `${BASE} or tell me I may light the lamp`,
        `${BASE} and tell me which lamp stays`,
        `${BASE} and tell me whether to keep the lamp`,
        `${BASE} instead of the old one`,
      ]),
    ).toEqual([]);
    // "or not" offers nothing else.
    expect(
      judged('Try the new lantern app and tell me whether it works or not'),
    ).toBe('try');
  });

  test('later work that needs the result', () => {
    expect(
      caught([
        `${BASE}, so I can finish the lamp`,
        `${BASE} so that the lamp gets built`,
        `${BASE} before I light the next lamp`,
        `${BASE}, then I light the next lamp`,
        `${BASE}; I need its log`,
      ]),
    ).toEqual([]);
  });

  test('a second action joined on', () => {
    expect(
      caught([
        `${BASE}, then send yourself a lamp`,
        `${BASE} and paste the lamp list here`,
        `${BASE} and connect the lamp`,
        `${BASE}; also restart the lamp`,
      ]),
    ).toEqual([]);
  });

  test('a step that a check refused, in the question line', () => {
    expect(
      caught([
        `${BASE}: the sandbox refused it here`,
        `${BASE} (blocked by it)`,
      ]),
    ).toEqual([]);
  });
});

describe('the context lines can only stop it', () => {
  test('a sign-in or a password', () => {
    expect(
      letThrough([
        'Step 1: sign in to the garden page.',
        'It needs your garden password.',
        'Step 2: log in again.',
      ]),
    ).toEqual([]);
    // One that may never come is no step, but the rest of the line still counts.
    expect(
      letThrough(['If the page asks you to sign in, sign in as the gardener.']),
    ).toHaveLength(1);
    expect(
      letThrough([
        'If the page asks you to sign in, sign in and click Always Allow.',
      ]),
    ).toEqual([]);
  });

  test('a permission prompt', () => {
    expect(
      letThrough([
        'Step 3: click Always Allow on each prompt.',
        'If macOS asks, click Allow.',
        'Allow any alert of the garden wall.',
        'It needs the camera permission.',
        'A macOS prompt comes up once.',
      ]),
    ).toEqual([]);
  });

  test('an unlocked Mac, private data, or something only he may do', () => {
    expect(
      letThrough([
        'The Mac must stay unlocked for it.',
        'It shows your private lamp diary.',
        'It reads your real photo library.',
        'It opens the bank page.',
        'Only you may light this lamp.',
      ]),
    ).toEqual([]);
  });

  test('a step that a check refused to the session', () => {
    expect(
      letThrough([
        'The sandbox refused the same step here.',
        'My own try was blocked by the garden wall.',
      ]),
    ).toEqual([]);
  });

  test('any other line changes nothing, and none makes a question match', () => {
    expect(
      judged(BASE, {
        context: ['It is built and tested.', 'Only you can see the phone.'],
      }),
    ).toBe('try');
    expect(
      judged('Look at the lamp', {
        context: [BASE, 'Try the new lantern app and tell me what happened.'],
      }),
    ).toBeNull();
  });
});
