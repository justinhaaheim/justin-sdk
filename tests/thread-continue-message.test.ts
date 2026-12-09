/**
 * The message a Submit in the Triage app sends into an open session
 * (home-base-qzftf.42.1 criteria 1 and 2; home-base-taxig.2 criteria 3, 4, 7
 * and 9). One test per required sentence, each checked against the literal
 * words, so removing a sentence from the builder fails its test.
 *
 * NEGATIVE CONTROLS (run by hand, recorded on home-base-qzftf.42.1): each
 * sentence was removed from buildContinueMessage in turn and its test failed;
 * the MACHINE_TEXT entry was removed from handoff-chain.ts and the classifier
 * test failed.
 */

import {describe, expect, test} from 'bun:test';

import {
  buildContinueMessage,
  type ContinueMessageInput,
  cutAnswer,
} from '../src/thread/continue-message';
import {classifyUserLine} from '../src/thread/handoff-chain';

const FULL: ContinueMessageInput = {
  answered: [
    {answer: 'b: ship it on Friday', id: 'Q512', title: 'When do we ship?'},
    {answer: 'yes', id: 'Q513', title: 'Keep the old flag?'},
  ],
  otherOpen: [{id: 'Q520', priority: 2, title: 'Rename the tab?'}],
  stillBlocking: [{id: 'Q514', priority: 0, title: 'Delete the old export?'}],
};

const text = buildContinueMessage(FULL);
const lines = text.split('\n');

describe('the continue message: every required sentence', () => {
  test('it opens with the automated line (taxig.2 criterion 3)', () => {
    expect(lines[0]).toBe(
      '[Automated message from the Triage app. Justin did not type this. He pressed Submit, and a new tool wrote this text. The tool can be wrong.]',
    );
  });

  test('it lists each answered question by id with his answer, and says to read them with thread answers (criterion 7)', () => {
    expect(text).toContain(
      'Justin answered these questions of this session in the Triage app. His answers are recorded:\n- Q512: When do we ship?\n  His answer: b: ship it on Friday\n- Q513: Keep the old flag?\n  His answer: yes\nRead his answers with `bun run justin-sdk thread answers` before you act.',
    );
  });

  test('it says to go on only where his answers are clear, and otherwise to ask again (criterion 7)', () => {
    expect(text).toContain(
      'Go on only where his answers are clear and give you what you need. If an answer is unclear, does not fit its question, or leaves you unsure, ask again with `thread ask`. Do not guess.',
    );
  });

  test('it lists the still-blocking questions and says not to go past them (Q581 default a)', () => {
    expect(text).toContain(
      'These questions of this session still block you, and he has not answered them. Do not go past these: act only on what his answers unblock.\n- Q514 (P0): Delete the old export?',
    );
  });

  test('it lists the other open questions as not approved, and says to raise one to P0 and stop (criterion 4)', () => {
    expect(text).toContain(
      'He did not answer these open questions. He may not have seen them; his Submit is not approval of their defaults.\n- Q520 (P2): Rename the tab?\nIf any of them now looks like one you should not go on without him, raise it to P0 and stop.',
    );
  });

  test('it ends with the prime directive and advisor line (criterion 6)', () => {
    expect(text.trimEnd().split('\n').at(-1)).toBe(
      'The prime directive applies in full. If you have any doubt, consult the advisor. Stopping, or asking again, is a fine outcome.',
    );
  });
});

describe('the continue message: shape', () => {
  test('empty lists drop their sections, headings included', () => {
    const bare = buildContinueMessage({
      answered: FULL.answered,
      otherOpen: [],
      stillBlocking: [],
    });
    expect(bare).not.toContain('still block you');
    expect(bare).not.toContain('He did not answer these open questions');
    expect(bare).not.toContain('raise it to P0');
    expect(bare).not.toContain('\n\n\n');
    const noAnswers = buildContinueMessage({
      answered: [],
      otherOpen: [],
      stillBlocking: [],
    });
    expect(noAnswers).not.toContain('Justin answered these questions');
    expect(noAnswers).not.toContain('Read his answers');
  });

  test('an unknown priority is said, never shown as a number', () => {
    const unknown = buildContinueMessage({
      answered: [],
      otherOpen: [],
      stillBlocking: [{id: 'Q530', priority: null, title: 'Odd one'}],
    });
    expect(unknown).toContain('- Q530 (priority unknown): Odd one');
  });

  test('an answer over 600 characters is cut, with the pointer to thread answers', () => {
    const long = 'x'.repeat(601);
    expect(cutAnswer(long)).toBe(
      `${'x'.repeat(600)}… (cut; read it whole with \`bun run justin-sdk thread answers\`)`,
    );
    expect(cutAnswer('x'.repeat(600))).toBe('x'.repeat(600));
    const message = buildContinueMessage({
      answered: [{answer: long, id: 'Q540', title: 'Long'}],
      otherOpen: [],
      stillBlocking: [],
    });
    expect(message).toContain(
      '(cut; read it whole with `bun run justin-sdk thread answers`)',
    );
    expect(message).not.toContain('x'.repeat(601));
  });

  test('a multi-line answer keeps its lines, indented under it', () => {
    const message = buildContinueMessage({
      answered: [{answer: 'one\ntwo', id: 'Q541', title: 'Lines'}],
      otherOpen: [],
      stillBlocking: [],
    });
    expect(message).toContain('  His answer: one\n    two\n');
  });
});

describe('the message log reads the message as machine text (criterion 2)', () => {
  test('the whole message is machine text, never his words', () => {
    expect(classifyUserLine(text)).toBe('machine');
  });

  test('a typed line that only mentions the Triage app stays his', () => {
    expect(classifyUserLine('Automated message from the Triage app?')).toBe(
      'typed',
    );
  });
});
