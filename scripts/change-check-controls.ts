#!/usr/bin/env bun
/**
 * Negative controls for `thread ask`'s change check (home-base-5igc3.127.3):
 * tests/thread-ask-change-matcher.test.ts, tests/thread-ask-change-check.test.ts
 * and home-base's scripts/replay-change-check.test.ts.
 *
 * Each control breaks one rule in one source file, runs the one test that
 * guards it, by its name, and requires that test to FAIL. The file is restored
 * after every control. A control whose text is not found exactly once is itself
 * a failure, so it cannot pass because the code moved. A run in which no test
 * matched is a failure too.
 *
 * While this runs, a source file is briefly wrong in this checkout: do not run
 * `bun run signal`, a test or a commit here until it exits.
 *
 *   bun run test:change-check:controls [--help] [<word of the name>…]
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

const ROOT = resolve(import.meta.dirname, '..');
const HOME_BASE = resolve(ROOT, '..', '..');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'change-check-controls: break each rule of the thread ask change check, run the test that guards it, and require it to fail. Rewrites files under src/ briefly and restores them. Give a word to run only the controls whose name holds it.\n',
  );
  process.exit(0);
}

interface Control {
  file: string;
  find: string;
  name: string;
  replace: string;
  /** The name of the test that must fail. */
  test: string;
}

const MATCHER = 'src/thread/ask-change-check.ts';
const ASK = 'src/thread/ask.ts';
const COMMAND = 'src/thread/command.ts';
const PRINTED = 'src/thread/ask-permission-refusal.ts';
const REFUSAL = 'src/thread/ask-change-refusal.ts';
const REPLAY = '../../scripts/replay-change-check.ts';

const TEST_FILES: Readonly<Record<string, string>> = {
  [MATCHER]: 'tests/thread-ask-change-matcher.test.ts',
  [REPLAY]: 'scripts/replay-change-check.test.ts',
};
const FILING_TESTS = 'tests/thread-ask-change-check.test.ts';

const FILES_IT = 'a change, a document or a command files it, with no word';
const ONE_LINE = 'is refused in one line when repeated, empty';
const LAST_LINE = 'is the last context line of every question it is given on';
const COMMAND_LINE = 'on the command line its reason is never read as a word';
const PASTED = 'pasted into a shell: nothing with the placeholder in';
const EVERY_FLAG = 'carry every flag thread ask has';
const ALONE = 'its refusal alone, then the change check once --anyway';

const CONTROLS: Control[] = [
  // Which questions.
  {
    file: MATCHER,
    find: "if (input.form === 'do') return null;",
    name: 'matcher: a do question is looked at',
    replace: '',
    test: 'whatever the form, except do',
  },
  {
    file: MATCHER,
    find: '[question, ...input.context].some',
    name: 'matcher: the context cannot stop it',
    replace: '[question].some',
    test: 'a context line can stop it from firing',
  },
  {
    file: MATCHER,
    find: 'if (WH_QUESTION.test(sentence)) continue;',
    name: 'matcher: "Which …" is looked at',
    replace: '',
    test: 'Which is next: merge the lantern branch, paint the shed, sweep?',
  },
  {
    file: MATCHER,
    find: 'if (EVERY_TIME.test(question)) return null;',
    name: 'matcher: a permission for every time',
    replace: '',
    test: 'May I merge the lantern branch into main whenever it is green?',
  },
  {
    file: MATCHER,
    find: 'rest != null && !offersAnotherChoice(rest);',
    name: 'matcher: a second choice',
    replace: 'rest != null;',
    test: 'Merge the lantern branch into main, or open a new one?',
  },
  {
    file: MATCHER,
    find: 'MAIN_IN.test(rest) || OWN_BRANCH',
    name: 'matcher: main merged into a branch',
    replace: 'OWN_BRANCH',
    test: 'May I merge main into the lantern branch?',
  },
  {
    file: MATCHER,
    find: 'OWN_BRANCH.test(rest) || ANY_CHANGE',
    name: 'matcher: a branch of its own',
    replace: 'ANY_CHANGE',
    test: 'May I land the fix on a new branch?',
  },
  {
    file: MATCHER,
    find: ' || ANY_CHANGE.test(rest)',
    name: 'matcher: a kind of change',
    replace: '',
    test: 'May I merge finished branches to main?',
  },
  {
    file: MATCHER,
    find: 'return TO_MAIN.test(rest) || CODE_CHANGE.test(rest);',
    name: 'matcher: anything merged',
    replace: 'return true;',
    test: 'May I merge the two seed lists?',
  },
  {
    file: MATCHER,
    find: 'if (bare && !OBJECT.test(rest)) return false;',
    name: 'matcher: "Merge conflict" as a verb',
    replace: '',
    test: 'Merge conflict in the lantern branch: keep your side?',
  },
  {
    file: MATCHER,
    find: 'settled(edit) && AS_DRAFTED.test(edit)',
    name: 'matcher: an edit that is only proposed',
    replace: 'settled(edit) && /as (?:drafted|proposed)/u.test(edit)',
    test: 'Change the watering day as proposed?',
  },
  {
    file: MATCHER,
    find: "if (settled(put) && TEXT_LIVE.test(put)) return 'wording';",
    name: 'matcher: text put live',
    replace: '',
    test: 'May I put the new shed rule live?',
  },
  {
    file: MATCHER,
    find: '(DRAFTED_TEXT.test(add) || THESE_LINES.test(add))',
    name: 'matcher: lines added',
    replace: 'false',
    test: 'Add these three lines to the shed guide?',
  },
  {
    file: MATCHER,
    find: 'ask.run != null || askChangesOf(ask.context).entries.length > 0',
    name: 'matcher: a change line names nothing',
    replace: 'ask.run != null',
    test: 'a question names its change by a change line',
  },
  // Filing.
  {
    file: ASK,
    find: "resolveThreadConfig({cwd, env}).changeCheck;\n    if (knob.unknown != null) return {kind: 'notRun', why: knob.unknown};\n    if (!knob.enabled) return {kind: 'passes'};",
    name: 'filing: the switch is ignored',
    replace: 'resolveThreadConfig({cwd, env}).changeCheck;',
    test: 'read from the user file and from the repo file, and off files',
  },
  {
    file: ASK,
    find: "resolveThreadConfig({cwd, env}).changeCheck;\n    if (knob.unknown != null) return {kind: 'notRun', why: knob.unknown};",
    name: 'filing: a config that cannot be read is not said',
    replace:
      "resolveThreadConfig({cwd, env}).changeCheck;\n    if (knob.unknown != null) return {kind: 'passes'};",
    test: 'a config that cannot be read files the question',
  },
  {
    file: ASK,
    find: "return {kind: change == null ? 'passes' : 'fires'};\n  } catch (error) {",
    name: 'filing: a throw stops the question',
    replace:
      "return {kind: change == null ? 'passes' : 'fires'};\n  } catch (error) {\n    throw error;",
    test: 'a throw in the check does the same',
  },
  {
    file: ASK,
    find: "if (fields.form === 'do') return {kind: 'passes'};",
    name: 'filing: a do question reaches the check',
    replace: '',
    test: 'a throw in the check does the same',
  },
  {
    file: ASK,
    find: 'if (permission != null && permission === change) {',
    name: 'filing: two lines for one unreadable config',
    replace: 'if (permission === 0) {',
    test: 'a config that cannot be read files the question',
  },
  {
    file: ASK,
    find: "return {kind: change == null ? 'passes' : 'fires'};",
    name: 'filing: every question is sent back',
    replace: "return {kind: 'fires'};",
    test: 'an approval of something with no diff is filed as before',
  },
  {
    file: ASK,
    find: "if (permission.kind === 'fires' && valid.anyway == null) {",
    name: 'filing: the change check speaks before the permission check',
    replace: "if (permission.kind === 'fires' && valid.question === '') {",
    test: ALONE,
  },
  {
    file: ASK,
    find: '{anyway: valid.anyway ?? null,',
    name: 'filing: the printed command loses --anyway',
    replace: '{anyway: null,',
    test: ALONE,
  },
  {
    file: ASK,
    find: '    (options.changes ?? []).length > 0 ||\n',
    name: 'filing: --change does not settle it',
    replace: '',
    test: FILES_IT,
  },
  {
    file: ASK,
    find: '    (options.documents ?? []).length > 0 ||\n',
    name: 'filing: --document does not settle it',
    replace: '',
    test: FILES_IT,
  },
  {
    file: ASK,
    find: '    carriesChange(valid.fields);',
    name: 'filing: --run does not settle it',
    replace: '    false;',
    test: FILES_IT,
  },
  // --no-change.
  {
    file: ASK,
    find: 'namesChange || valid.noChange != null',
    name: 'no-change: does not file it',
    replace: 'namesChange',
    test: LAST_LINE,
  },
  {
    file: ASK,
    find: '[...fields.context, noChangeContextLine(valid.noChange)]',
    name: 'no-change: first, not last',
    replace: '[noChangeContextLine(valid.noChange), ...fields.context]',
    test: LAST_LINE,
  },
  {
    file: ASK,
    find: "if (noChange === '') {",
    name: 'no-change: empty is taken',
    replace: "if (noChange === '-') {",
    test: ONE_LINE,
  },
  {
    file: REFUSAL,
    find: 'return words === NO_CHANGE_PLACEHOLDER;',
    name: 'no-change: the placeholder is taken',
    replace: 'return words === reason;',
    test: ONE_LINE,
  },
  {
    file: ASK,
    find: '(input.changes ?? []).length + (input.documents ?? []).length > 0',
    name: 'no-change: beside a document is taken',
    replace: '(input.changes ?? []).length > 0',
    test: ONE_LINE,
  },
  {
    file: COMMAND,
    find: "                'no-change',\n              ]),",
    name: 'no-change: given twice is not named',
    replace: '              ]),',
    test: COMMAND_LINE,
  },
  {
    file: COMMAND,
    find: ".parserConfiguration({'boolean-negation': false})",
    name: 'no-change: read as --change false',
    replace: '',
    test: COMMAND_LINE,
  },
  // The printed commands.
  {
    file: ASK,
    find: '(input.changes ?? []).includes(CHANGE_PLACEHOLDER)',
    name: 'printed: the --change placeholder is not named',
    replace: 'false',
    test: PASTED,
  },
  {
    file: ASK,
    find: '(input.documents ?? []).includes(DOCUMENT_PLACEHOLDER)',
    name: 'printed: the --document placeholder is not named',
    replace: 'false',
    test: PASTED,
  },
  {
    file: PRINTED,
    find: "      ...one('default', ask.default),\n",
    name: 'printed: --default is lost',
    replace: '',
    test: PASTED,
  },
  {
    file: PRINTED,
    find: "      ...one('timeout', ask.timeout),\n",
    name: 'printed: --timeout is lost',
    replace: '',
    test: EVERY_FLAG,
  },
  {
    file: PRINTED,
    find: "      ...(ask.defaultWaits === true ? ['--default-waits'] : []),\n",
    name: 'printed: --default-waits is lost',
    replace: '',
    test: EVERY_FLAG,
  },
  {
    file: PRINTED,
    find: "      ...(ask.riskyDefault === true ? ['--risky-default'] : []),\n",
    name: 'printed: --risky-default is lost',
    replace: '',
    test: '--risky-default, which no ask can hold beside --timeout',
  },
  {
    file: PRINTED,
    find: "      ...one('no-change', ask.noChange),\n",
    name: 'printed: the permission refusal loses --no-change',
    replace: '',
    test: "the permission refusal's own command keeps --no-change",
  },
  {
    file: COMMAND,
    find: "            .option('no-change', {",
    name: 'printed: a new flag of thread ask is named nowhere',
    replace:
      "            .option('colour', {describe: 'x', type: 'string' as const})\n            .option('no-change', {",
    test: EVERY_FLAG,
  },
  // The replay.
  {
    file: REPLAY,
    find: '    result.home.unlabelled.length === 0 &&\n',
    name: 'replay: an unlabelled home-base catch passes',
    replace: '',
    test: 'passes only when every home-base label holds',
  },
  {
    file: REPLAY,
    find: 'return total > 0 && right / total >= BAR;',
    name: 'replay: any share meets the bar',
    replace: 'return total > 0;',
    test: 'the bar: four of five is met',
  },
  {
    file: REPLAY,
    find: 'askChangesOf(context).entries.length > 0 ||',
    name: 'replay: a named change is sent back',
    replace: '',
    test: 'a question that names its change is counted',
  },
  {
    file: REPLAY,
    find: '(question) => !options.homeBaseOnly || isHomeBase(question.id),',
    name: 'replay: the held-out set shows while tuning',
    replace: '() => true,',
    test: '--home-base-only names no other repo',
  },
];

function runTest(control: Control): {failed: number; ran: number} {
  const run = spawnSync(
    process.execPath,
    [
      'test',
      '--timeout=60000',
      TEST_FILES[control.file] ?? FILING_TESTS,
      '-t',
      control.test.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`),
    ],
    {
      cwd: control.file === REPLAY ? HOME_BASE : ROOT,
      encoding: 'utf-8',
    },
  );
  const count = (word: string): number =>
    Number(new RegExp(`^ *(\\d+) ${word}$`, 'mu').exec(run.stderr)?.[1] ?? 0);
  const failed = count('fail');
  return {failed, ran: failed + count('pass')};
}

const only = process.argv.slice(2);
let bad = 0;
for (const control of CONTROLS) {
  if (only.length > 0 && !only.some((word) => control.name.includes(word))) {
    continue;
  }
  const path = join(ROOT, control.file);
  const text = readFileSync(path, 'utf-8');
  const found = text.split(control.find).length - 1;
  if (found !== 1) {
    bad += 1;
    console.log(
      `BAD   ${control.name}: its text is there ${found} times, not once`,
    );
    continue;
  }
  let result: {failed: number; ran: number};
  try {
    writeFileSync(
      path,
      text.replace(control.find, () => control.replace),
    );
    result = runTest(control);
  } finally {
    writeFileSync(path, text);
  }
  const caught = result.failed > 0;
  if (!caught) bad += 1;
  console.log(
    `${caught ? 'ok   ' : 'BAD  '} ${control.name}: ${result.failed} of ${result.ran} failed`,
  );
}
console.log(
  bad === 0 ? 'Every control was caught.' : `${bad} control(s) not caught.`,
);
process.exit(bad === 0 ? 0 : 1);
