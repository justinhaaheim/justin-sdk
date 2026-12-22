/**
 * The links that open a report's questions in the Triage app
 * (home-base-5igc3.124): the lookup's outcomes against a stand-in `triage`,
 * and how the renderers print them. Every question and id is invented, and no
 * test reaches this Mac's inbox: the stand-in is passed in as the home-base.
 *
 * Which commands look up is in thread-status-message.test.ts and
 * thread-mod-report.test.ts, on real reports.
 */
import type {HomeBase} from '../src/repo-status/project-state/home-base';
import type {AskBeadView, TriageLinksLookup} from '../src/thread/ask-render';

import {describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {renderAskDescription} from '../src/thread/ask-format';
import {
  ansiAllOfThem,
  linksRead,
  markdownAllOfThem,
  renderAsks,
} from '../src/thread/ask-render';
import {
  lookUpTriageLinks,
  TRIAGE_LINKS_ENV_VAR,
} from '../src/thread/triage-links';

const QUESTIONS = [
  {beadId: 'kiln-a.1', id: 'Q107'},
  {beadId: 'kiln-a.2', id: 'Q108'},
];
const NOT_PLACED = 'Q108 is no open question in the inbox';
const ANSWER = {
  app: {installed: true, reason: null},
  focus: null as unknown,
  links: [
    {id: 'Q107', reason: null, url: 'triage://question/Q107'},
    {id: 'Q108', reason: NOT_PLACED, url: null},
  ],
  version: 1,
};

/** A home-base whose `triage` is this script. */
function standIn(script: string): {home: HomeBase; root: string} {
  const root = mkdtempSync(join(tmpdir(), 'sdk-triage-links-'));
  const triage = join(root, 'triage.ts');
  writeFileSync(triage, script);
  return {
    home: {kind: 'found', root, threads: join(root, 'threads.ts'), triage},
    root,
  };
}

/** The lookup with the test run's own switch (`off`) lifted. */
async function lookUp(
  script: string,
  options: {
    config?: unknown;
    deadlineMs?: number;
    env?: Record<string, string>;
    home?: HomeBase;
  } = {},
): Promise<{lookup: null | TriageLinksLookup; root: string}> {
  const {home, root} = standIn(script);
  const xdg = join(root, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify(options.config ?? {}),
  );
  return {
    lookup: await lookUpTriageLinks(
      {
        cwd: root,
        env: {
          ...process.env,
          [TRIAGE_LINKS_ENV_VAR]: 'on',
          XDG_CONFIG_HOME: xdg,
          ...options.env,
        },
        questions: QUESTIONS,
      },
      {deadlineMs: options.deadlineMs, home: options.home ?? home},
    ),
    root,
  };
}

const print = (value: unknown): string =>
  `await Bun.write('argv.json', JSON.stringify(process.argv.slice(2)));
console.log(${JSON.stringify(JSON.stringify(value))});`;

function failure(lookup: null | TriageLinksLookup): string {
  if (lookup?.kind !== 'failed') {
    throw new Error(`not failed: ${JSON.stringify(lookup)}`);
  }
  return lookup.reason;
}

describe('the lookup runs `triage links` once and reads its answer (TL3)', () => {
  test('read: each question by its bead id, the focus link counted', async () => {
    const {lookup, root} = await lookUp(
      print({
        ...ANSWER,
        focus: {
          ids: ['Q107', 'Q109'],
          leftOut: 3,
          url: 'triage://focus-view?items=Q107,Q109',
        },
      }),
    );
    expect(JSON.parse(readFileSync(join(root, 'argv.json'), 'utf8'))).toEqual([
      'links',
      '--json',
      'Q107',
      'Q108',
    ]);
    expect(lookup).toEqual({
      focus: {count: 2, notInIt: 4, url: 'triage://focus-view?items=Q107,Q109'},
      kind: 'read',
      links: new Map([
        ['kiln-a.1', {id: 'Q107', reason: null, url: 'triage://question/Q107'}],
        ['kiln-a.2', {id: 'Q108', reason: NOT_PLACED, url: null}],
      ]),
    });
  });

  test('notSetUp: no home-base, or no Triage app', async () => {
    const none = await lookUp(print(ANSWER), {
      home: {kind: 'notFound', reason: 'no home-base here'},
    });
    expect(none.lookup).toEqual({
      kind: 'notSetUp',
      reason: 'no home-base here',
    });
    const noApp = await lookUp(
      print({...ANSWER, app: {installed: false, reason: 'no app here'}}),
    );
    expect(noApp.lookup).toEqual({kind: 'notSetUp', reason: 'no app here'});
  });

  test('off: the knob or the variable, and nothing is run', async () => {
    const knob = await lookUp(print(ANSWER), {
      config: {componentConfig: {thread: {triageLinks: false}}},
    });
    const variable = await lookUp(print(ANSWER), {
      env: {[TRIAGE_LINKS_ENV_VAR]: 'off'},
    });
    for (const run of [knob, variable]) {
      expect(run.lookup).toEqual({kind: 'off'});
      expect(existsSync(join(run.root, 'argv.json'))).toBe(false);
    }
  });

  test('failed at the deadline, with everything it started killed', async () => {
    const {lookup, root} = await lookUp(
      `Bun.spawn(['/bin/sh', '-c', 'sleep 2; touch late']);
await Bun.sleep(60_000);`,
      {deadlineMs: 700},
    );
    expect(failure(lookup)).toBe('`triage links` gave no answer in 0.7 s');
    await Bun.sleep(2_500);
    expect(existsSync(join(root, 'late'))).toBe(false);
  });

  test.each([
    ['output that is not JSON', `console.log('hello');`, 'is not JSON'],
    ['no output', ``, 'is not JSON'],
    ['another version', print({...ANSWER, version: 2}), 'known shape'],
    [
      'a link with neither url nor reason',
      print({...ANSWER, links: [{id: 'Q107', reason: null, url: null}]}),
      'known shape',
    ],
    [
      'an address that would end the markdown link',
      print({
        ...ANSWER,
        links: [{id: 'Q107', reason: null, url: 'triage://question/Q1)x'}],
      }),
      'known shape',
    ],
    [
      'an answer for fewer questions',
      print({...ANSWER, links: ANSWER.links.slice(0, 1)}),
      'gave no answer for Q108',
    ],
    [
      'an exit that is not 0, whatever it printed',
      `${print(ANSWER)}
console.error('usage: lines');
console.error('triage: the inbox did not load');
process.exit(1);`,
      '(exit 1): triage: the inbox did not load',
    ],
  ])('failed, never notSetUp or "no link": %s', async (_name, script, why) => {
    expect(failure((await lookUp(script)).lookup)).toContain(why);
  });

  test('no question: nothing is looked up', async () => {
    const env = {...process.env, [TRIAGE_LINKS_ENV_VAR]: 'on'};
    expect(
      await lookUpTriageLinks({cwd: tmpdir(), env, questions: []}),
    ).toBeNull();
  });

  test("a test without a stand-in never reaches this Mac's inbox", async () => {
    const input = {cwd: tmpdir(), questions: QUESTIONS};
    expect(await lookUpTriageLinks({...input, env: {...process.env}})).toEqual({
      kind: 'off',
    });
    const env = {...process.env, [TRIAGE_LINKS_ENV_VAR]: 'on'};
    expect(failure(await lookUpTriageLinks({...input, env}))).toContain(
      'a test never reads the inbox',
    );
  });
});

function question(id: string, title: string): AskBeadView {
  return {
    description: renderAskDescription({
      context: ['Both kilns are cold.'],
      default: {kind: 'text', text: 'the small one'},
      form: 'pick',
      header: null,
      options: [
        {label: 'The small one', why: null},
        {label: 'The big one', why: null},
      ],
      recommended: 0,
    }),
    id,
    priority: 2,
    title,
  };
}

const READ: TriageLinksLookup = {
  focus: {
    count: 2,
    notInIt: 1,
    url: 'triage://focus-view?items=Q107,Q109',
  },
  kind: 'read',
  links: new Map([
    ['kiln-a.1', {id: 'Q107', reason: null, url: 'triage://question/Q107'}],
    ['kiln-a.2', {id: 'Q108', reason: `${NOT_PLACED}.`, url: null}],
  ]),
};
const ASKS = [
  question('kiln-a.1', 'Which kiln fires first?'),
  question('kiln-a.2', 'Who loads it?'),
  question('kiln-a.3', 'Not looked up?'),
];
const IDS = new Map([['kiln-a.1', 'Q107']]);
const osc = (url: string, label: string): string =>
  `\u001B]8;;${url}\u0007${label}\u001B]8;;\u0007`;

describe('what is printed (TL6, TL7)', () => {
  test.each([1, 2] as const)(
    'markdown, item gap %d: the line right under the title',
    (itemGap) => {
      const text = renderAsks(ASKS, {
        ids: IDS,
        itemGap,
        links: linksRead(READ),
        style: PLAIN_STYLE,
      });
      expect(text).toContain(
        '**Which kiln fires first?** (kiln-a.1)\n\n   **Triage:** [Open Q107 in Triage](triage://question/Q107)\n\n   - Both kilns',
      );
      expect(text).toContain(
        `**Who loads it?** (kiln-a.2)\n\n   **Triage:** no link: ${NOT_PLACED}\n\n   - Both kilns`,
      );
      expect(text).toContain(
        '**Not looked up?** (kiln-a.3)\n\n   - Both kilns',
      );
    },
  );

  const compact = new Map(
    ASKS.map((ask) => [ask.id, {compact: true, mark: null}] as const),
  );

  test('markdown, one line: the link at its end, nothing without one', () => {
    const lines = renderAsks(ASKS.slice(0, 2), {
      ids: IDS,
      links: linksRead(READ),
      shown: compact,
      style: PLAIN_STYLE,
    }).split('\n\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEndWith(
      '(kiln-a.1) · [Open in Triage](triage://question/Q107)',
    );
    expect(lines[1]).toEndWith('(kiln-a.2)');
  });

  test('a terminal: a real link when its text stays whole, else the address', () => {
    const at = (width: number, shown?: typeof compact): string =>
      renderAsks(ASKS.slice(0, 1), {
        ids: IDS,
        links: linksRead(READ),
        ...(shown == null ? {} : {shown}),
        style: {color: true, width},
      });
    expect(at(100)).toContain(
      osc('triage://question/Q107', 'Open Q107 in Triage'),
    );
    expect(at(100, compact)).toContain(
      osc('triage://question/Q107', 'Open in Triage'),
    );
    // A question shown by a long bead id, at a width that breaks its text.
    const id = 'kiln-and-loading-a.1';
    const url = `triage://question/${id}`;
    const narrow = renderAsks(ASKS.slice(0, 1), {
      links: new Map([['kiln-a.1', {id, reason: null, url}]]),
      style: {color: true, width: 50},
    });
    expect(narrow).not.toContain('\u001B]8;');
    expect(narrow).toContain(url);
  });

  test('no lookup, notSetUp and off print nothing at all', () => {
    const none = renderAsks(ASKS, {ids: IDS, itemGap: 2, style: PLAIN_STYLE});
    for (const lookup of [
      null,
      {kind: 'off'},
      {kind: 'notSetUp', reason: 'no app here'},
    ] as const) {
      expect(
        renderAsks(ASKS, {
          ids: IDS,
          itemGap: 2,
          links: linksRead(lookup),
          style: PLAIN_STYLE,
        }),
      ).toBe(none);
      expect(markdownAllOfThem(lookup)).toBe('');
      expect(ansiAllOfThem(lookup, {color: true, width: 80})).toBe('');
    }
    expect(none).not.toContain('Triage');
  });

  test('one line for all of them, and one for a failed lookup', () => {
    const color = {color: true, width: 100};
    expect(markdownAllOfThem(READ)).toBe(
      '**In one link:** [Open 2 open questions in Triage](triage://focus-view?items=Q107,Q109) (1 more is not in it)',
    );
    expect(ansiAllOfThem(READ, color)).toContain(
      `${osc('triage://focus-view?items=Q107,Q109', 'Open 2 open questions in Triage')} (1 more is not in it)`,
    );
    expect(markdownAllOfThem({...READ, focus: null})).toBe('');
    const failed = {kind: 'failed', reason: 'the inbox did not load.'} as const;
    expect(markdownAllOfThem(failed)).toBe(
      '*Triage links could not be made: the inbox did not load.*',
    );
    expect(ansiAllOfThem(failed, color)).toContain(
      'Triage links could not be made: the inbox did not load.',
    );
  });
});
