#!/usr/bin/env bun
/**
 * Negative controls for `thread ask`'s try check (home-base-5igc3.139.1):
 * tests/thread-ask-try-matcher.test.ts and tests/thread-ask-try-check.test.ts.
 * Built as change-check-controls.ts is.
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
 *   bun run test:try-check:controls [--help] [<word of the name>…]
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

const ROOT = resolve(import.meta.dirname, '..');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'try-check-controls: break each rule of the thread ask try check, run the test that guards it, and require it to fail. Rewrites files under src/ briefly and restores them. Give a word to run only the controls whose name holds it.\n',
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

const MATCHER = 'src/thread/ask-try-check.ts';
const ASK = 'src/thread/ask.ts';
const KNOB = 'src/thread/try-check-knob.ts';
const PRINTED = 'src/thread/ask-permission-refusal.ts';

const TEST_FILES: Readonly<Record<string, string>> = {
  [MATCHER]: 'tests/thread-ask-try-matcher.test.ts',
};
const FILING_TESTS = 'tests/thread-ask-try-check.test.ts';

/** One stop taken out: its whole rule becomes one that matches nothing. */
function stopOff(name: string, rule: string, test: string): Control {
  return {
    file: MATCHER,
    find: rule,
    name: `stop: ${name}`,
    replace: '/(?!)/u,',
    test,
  };
}

const CONTROLS: Control[] = [
  // What must stay a stop (T5), one rule at a time.
  stopOff(
    'a sign-in, in the question',
    String.raw`/\b(?:sign|signing|signed|log|logging|logged)[- ]?in(?:to)?\b|\blogins?\b/iu,`,
    'not caught: it must stay a stop a sign-in or a password',
  ),
  stopOff(
    'a sign-in, in a context line',
    String.raw`/\b(?:sign|signing|signed|log|logging|logged)[- ]?in(?:to)?\b|\blogins?\b/iu,`,
    'the context lines can only stop it a sign-in or a password',
  ),
  stopOff(
    'a password',
    String.raw`/\b(?:passwords?|passcodes?|passkeys?|credentials?|face id|touch id)\b/iu,`,
    'not caught: it must stay a stop a sign-in or a password',
  ),
  stopOff(
    'an account, or a yes',
    String.raw`/\baccounts?\b|\b(?:approv|authori[sz]|grant|accept|agree)\w*|\btrust\b/iu,`,
    'not caught: it must stay a stop an account, or a yes that he gives',
  ),
  {
    // Not `stopOff`: the rule holds a backtick, which ends String.raw.
    file: MATCHER,
    find: String.raw`/\balways allow\b|\b(?:click|tap|press|choose|clicking|tapping) `,
    name: 'stop: Always Allow',
    replace: '/(?!)',
    test: 'the context lines can only stop it a permission prompt',
  },
  stopOff(
    'allow the alert',
    String.raw`/\ballow (?:any|the|each|every|both|all|it|them|access)\b/iu,`,
    'not caught: it must stay a stop a macOS permission, or Always Allow',
  ),
  stopOff(
    'a permission or a macOS prompt',
    String.raw`/\bpermissions?\b|\bmacos (?:[\w-]+ )?prompts?\b/iu,`,
    'not caught: it must stay a stop a macOS permission, or Always Allow',
  ),
  stopOff(
    'an unlocked device, in the question',
    String.raw`/\bunlock\w*/iu,`,
    'not caught: it must stay a stop a device he must unlock',
  ),
  stopOff(
    'an unlocked device, in a context line',
    String.raw`/\bunlock\w*/iu,`,
    'the context lines can only stop it an unlocked Mac, private data',
  ),
  stopOff(
    'only you may',
    String.raw`/\bonly you (?:may|are allowed)\b/iu,`,
    'the context lines can only stop it an unlocked Mac, private data',
  ),
  stopOff(
    'private data',
    String.raw`/\b(?:private|personal|confidential|secrets?|medical|bank(?:ing)?|taxes|legal)\b/iu,`,
    'the context lines can only stop it an unlocked Mac, private data',
  ),
  stopOff(
    'his real data',
    String.raw`/\breal (?:[\w-]+ ){0,2}(?:data|photos?|files?|library|archive|database|accounts?|mail|messages?|calendar|money)\b/iu,`,
    'the context lines can only stop it an unlocked Mac, private data',
  ),
  stopOff(
    'the sandbox refused it',
    String.raw`/\b(?:sandbox|classifier|auto[- ]mode|safety check)\b[^.?!]{0,80}\b(?:refus\w*|block(?:s|ed)|den(?:y|ies|ied)|not let)\b/iu,`,
    'the context lines can only stop it a step that a check refused',
  ),
  stopOff(
    'refused or blocked by',
    String.raw`/\b(?:refused|blocked|denied) by\b/iu,`,
    'the context lines can only stop it a step that a check refused',
  ),
  stopOff(
    'creating, deleting, restoring',
    String.raw`/\b(?:creat|delet|restor|remov|eras|overwrit|uninstall|reset)\w*/iu,`,
    'not caught: it must stay a stop creating, deleting',
  ),
  stopOff(
    'clearing',
    String.raw`/\bclear(?:ing)? (?:the|your|all|out|its|this|that|these|those|any|old)\b/iu,`,
    'not caught: it must stay a stop creating, deleting',
  ),
  stopOff(
    'backing up, moving, wiping',
    String.raw`/\bback(?:ing)?[- ]?ups?\b|\b(?:mov|wip)(?:e|ing)\b/iu,`,
    'not caught: it must stay a stop creating, deleting',
  ),
  stopOff(
    'paying',
    String.raw`/\$\s?\d|\b(?:pay|paying|buy|buying|purchas\w*|order|subscrib\w*)\b/iu,`,
    'not caught: it must stay a stop paying',
  ),
  stopOff(
    'set-up, or changing a setting',
    String.raw`/\bset(?:ting)?[- ]?up\b|\b(?:enabl|disabl|configur)\w*|\bchang(?:e|ing)\b/iu,`,
    'not caught: it must stay a stop set-up, or a setting to change',
  ),
  stopOff(
    'merging or publishing',
    String.raw`/\b(?:merg|publish|deploy)\w*|\bpush (?:it|the|to|them|this)\b/iu,`,
    'not caught: it must stay a stop merging or publishing',
  ),
  stopOff(
    'a command to run',
    String.raw`/\b(?:re-?)?run(?:s|ning)?\b|\bterminal\b/iu,`,
    'not caught: it must stay a stop a command to run',
  ),
  stopOff(
    'a choice after or',
    String.raw`/\bor\b(?! not\b)/iu,`,
    'not caught: it must stay a stop a choice in words',
  ),
  stopOff(
    'which, whether to, instead',
    String.raw`/\b(?:which|choose|pick|decide|prefer|should|instead|rather)\b|\bwhether to\b/iu,`,
    'not caught: it must stay a stop a choice in words',
  ),
  stopOff(
    'so I can',
    String.raw`/\bso (?!far\b)/iu,`,
    'not caught: it must stay a stop later work that needs the result',
  ),
  stopOff(
    'before I, then I',
    String.raw`/\b(?:and|then|before|until|once|when|after|while) (?:i|we)\b|\bi (?:need|wait)\b/iu,`,
    'not caught: it must stay a stop later work that needs the result',
  ),
  stopOff(
    "Apple's software and settings",
    String.raw`/\b(?:ios|ipados|macos|watchos|tvos|xcode|developer mode|low power mode|bluetooth|wi-?fi)\b/iu,`,
    "not caught: it must stay a stop Apple's software and settings",
  ),
  stopOff(
    'the App Store',
    String.raw`/\b(?:app store|testflight)\b/iu,`,
    'not caught: it must stay a stop a page that other people see',
  ),
  // The rest of the matcher.
  {
    file: MATCHER,
    find: '...QUESTION_STOPS, JOINED_ACTION]',
    name: 'matcher: a second action',
    replace: '...QUESTION_STOPS]',
    test: 'not caught: it must stay a stop a second action joined on',
  },
  {
    file: MATCHER,
    find: 'if (SWITCHES.test(line)) return null;',
    name: 'matcher: turning on as set-up',
    replace: '',
    test: 'not caught: it must stay a stop turning something on as set-up',
  },
  {
    file: MATCHER,
    find: "if (SWITCHES.test(turnOn.what) || SWITCHES.test(turnOn.rest ?? '')) {",
    name: 'matcher: two things turned on',
    replace: 'if (false as boolean) {',
    test: 'not caught: it must stay a stop turning something on as set-up',
  },
  {
    file: MATCHER,
    find: "if (input.form === 'pick' || input.options > 0) return null;",
    name: 'matcher: a pick or options',
    replace: '',
    test: 'not caught: it must stay a stop a choice: a pick',
  },
  {
    file: MATCHER,
    find: 'if (input.priority !== 0) return null;',
    name: 'matcher: any priority',
    replace: '',
    test: 'in the forms do, approve and answer, and only for a P0',
  },
  {
    file: MATCHER,
    find: '.some((line) => STOPS_ANYWHERE.some((stop) => stop.test(line)))',
    name: 'matcher: the context is not read',
    replace: '.some(() => false)',
    test: 'the context lines can only stop it a permission prompt',
  },
  {
    file: MATCHER,
    find: "line.replace(SIGN_IN_IF_ASKED, '')",
    name: 'matcher: a sign-in that may never come stops it',
    replace: 'line',
    test: 'the context lines can only stop it a sign-in or a password',
  },
  {
    file: MATCHER,
    find: 'return A_THING.test(tried) && isThere',
    name: 'matcher: any thing can be tried',
    replace: 'return isThere',
    test: 'a thing that no session makes',
  },
  {
    file: MATCHER,
    find: 'return A_THING.test(tried) && isThere',
    name: 'matcher: it need not be new',
    replace: 'return A_THING.test(tried)',
    test: 'a thing that nothing says is new',
  },
  {
    file: MATCHER,
    find: 'return HOW_IT_WENT.test(looked) ||',
    name: 'matcher: how it went is not needed',
    replace: "return looked !== '' ||",
    test: 'open, install or read it, with nothing about',
  },
  {
    file: MATCHER,
    find: 'if (later.some((sentence) => !ASKS_HOW.test(sentence))) return null;',
    name: 'matcher: any second sentence',
    replace: '',
    test: 'a second sentence that asks or says something',
  },
  {
    file: MATCHER,
    find: "first.replace(PLACE, '')",
    name: 'matcher: the place before the ask',
    replace: 'first',
    test: 'caught: it only asks him to try finished work try or test it',
  },
  // The switch, the refusal and --anyway.
  {
    file: ASK,
    find: "    const knob = resolveThreadConfig({cwd, env}).tryCheck;\n    if (knob.unknown != null) return {kind: 'notRun', why: knob.unknown};\n    if (!knob.enabled) return {kind: 'passes'};",
    name: 'ask: the switch is ignored',
    replace:
      "    const knob = resolveThreadConfig({cwd, env}).tryCheck;\n    if (knob.unknown != null) return {kind: 'notRun', why: knob.unknown};",
    test: 'absent or false, the question is filed as before',
  },
  {
    file: ASK,
    find: 'resolveThreadConfig({cwd, env}).tryCheck;',
    name: 'ask: tied to the permission check',
    replace: 'resolveThreadConfig({cwd, env}).permissionCheck;',
    test: 'absent or false, the question is filed as before',
  },
  {
    file: ASK,
    find: ".tryCheck;\n    if (knob.unknown != null) return {kind: 'notRun', why: knob.unknown};",
    name: 'ask: an unreadable switch is silent',
    replace: '.tryCheck;',
    test: 'a config that cannot be read files the question',
  },
  {
    file: ASK,
    find: "if (tryIt.kind === 'fires' && valid.anyway == null) {",
    name: 'ask: a refusal files the question',
    replace: 'if (false as boolean) {',
    test: 'exit 2, nothing filed, why',
  },
  {
    file: ASK,
    find: "const sentBack = permission.kind === 'fires' || tryIt.kind === 'fires';",
    name: 'ask: no label',
    replace: "const sentBack = permission.kind === 'fires';",
    test: 'the printed command, pasted',
  },
  {
    file: ASK,
    find: "const sentBack = permission.kind === 'fires' || tryIt.kind === 'fires';",
    name: 'ask: --anyway where nothing fired',
    replace: 'const sentBack = true as boolean;',
    test: 'on a question no check would refuse, it changes nothing',
  },
  {
    file: ASK,
    find: '        : tryAnywayContextLine(valid.anyway);',
    name: 'ask: the wrong reason line',
    replace: '        : anywayContextLine(valid.anyway);',
    test: 'the printed command, pasted',
  },
  {
    file: ASK,
    find: "    {name: 'try check', why: outcome.tryCheckNotRun ?? null},",
    name: 'ask: a throw is silent',
    replace: '',
    test: 'a throw in the check does the same',
  },
  {
    file: PRINTED,
    find: "...(ask.do === true ? ['--do'] : []),",
    name: 'ask: --do is lost',
    replace: '',
    test: 'the printed command, pasted',
  },
  {
    file: KNOB,
    find: 'fallback: TRY_CHECK_DEFAULTS.enabled',
    name: 'ask: on by default',
    replace: 'fallback: true',
    test: 'off by default, and either file turns it on or off',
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
      cwd: ROOT,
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
