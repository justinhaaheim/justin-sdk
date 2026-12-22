/**
 * What a session reads when `thread popup-check` sends its pop-up back
 * (home-base-8etk4.4), and the `thread ask` command that files each question.
 *
 * Loaded only once the switch is on (popup-check.ts, H7). The permission
 * refusal is `thread ask`'s own (ask-permission-refusal.ts, H5); the text for
 * any other question is here.
 *
 * EVERY COMMAND FILES THE WHOLE QUESTION (H6). A pop-up has no length limits
 * and `thread ask` has: a question over QUESTION_MAX keeps the sentences that
 * ask as its line and moves the rest to `--context`, and a header over
 * HEADER_MAX goes there too. A preview is the one thing a question cannot
 * carry, and the text says so.
 */

import type {PermissionAction} from './ask-permission-check';
import type {AskAsTyped} from './ask-permission-refusal';
import type {PopupQuestion} from './popup-check';

import {
  pad,
  PLAIN_STYLE,
  sectionHeader,
  spacedList,
  stepColumn,
} from '../cli-style';
import {HEADER_MAX, oneLine, optionLetter, QUESTION_MAX} from './ask-format';
import {permissionAskedFor} from './ask-permission-check';
import {
  ANYWAY_PLACEHOLDER,
  askCommand,
  renderPopupPermissionRefusal,
} from './ask-permission-refusal';

/** What the printed command holds for the session to replace. */
export const PRIORITY_PLACEHOLDER = 'PRIORITY';

const RECOMMENDED = /^\(recommended\)\s*|\s*\(recommended\)$/iu;

/** The question's one line, and the text that did not fit in it. */
export function fitQuestion(question: string): {rest: string[]; title: string} {
  const whole = oneLine(question);
  if (whole.length <= QUESTION_MAX) return {rest: [], title: whole};
  const sentences = whole.split(/(?<=[.?!])\s+/u);
  const asks = (sentence: string) => /\?["'’)\]]*$/u.test(sentence);
  const title = sentences.filter(asks).join(' ');
  if (title !== '' && title.length <= QUESTION_MAX) {
    return {rest: [sentences.filter((s) => !asks(s)).join(' ')], title};
  }
  // No sentence is short enough: cut the line at a word, keep the whole below.
  const room = whole.slice(0, QUESTION_MAX - 1);
  const word = room.lastIndexOf(' ');
  return {
    rest: [whole],
    title: `${word > 0 ? room.slice(0, word) : room}…`,
  };
}

/** One question of the pop-up as the ask that files it. */
export function askOf(popup: PopupQuestion): AskAsTyped {
  const {rest, title} = fitQuestion(popup.question);
  const header = popup.header == null ? null : oneLine(popup.header);
  const headerFits = header != null && header.length <= HEADER_MAX;
  const labels = popup.options.map((option) => oneLine(option.label));
  const marked = labels.flatMap((label, index) =>
    RECOMMENDED.test(label) ? [index] : [],
  );
  const options = popup.options.map(({description}, index) => {
    const given = labels[index] ?? '';
    const bare = given.replace(RECOMMENDED, '');
    // `thread ask` marks one option, with --recommend. Where the pop-up marked
    // several, each keeps its mark, after the label, where the flag takes it.
    const label =
      bare === given || bare === ''
        ? given
        : marked.length === 1
          ? bare
          : `${bare} (Recommended)`;
    return description == null ? label : `${label}: ${oneLine(description)}`;
  });
  const [only] = marked;
  return {
    approve: false,
    context: [
      ...rest,
      ...(header != null && !headerFits ? [`Topic: ${header}`] : []),
      ...(popup.multiSelect ? ['More than one option can be chosen.'] : []),
    ],
    header: headerFits ? header : null,
    options,
    question: title,
    recommend: marked.length === 1 && only != null ? optionLetter(only) : null,
    sessionId: null,
    to: null,
  };
}

/** The allowed action the question only asks permission for, or null (H5). */
function permissionIn(popup: PopupQuestion): null | PermissionAction {
  return permissionAskedFor({
    context: [],
    form: popup.options.length > 0 ? 'pick' : 'answer',
    // A pop-up has no priority, and it stops its session like a P0.
    priority: 0,
    question: oneLine(popup.question),
  });
}

/** The text that sends any other pop-up to the inbox. */
function renderInboxRefusal(input: {
  commands: readonly string[];
  previews: boolean;
}): string {
  const body = stepColumn(0);
  const line = (value: string) => `${pad(body)}${value}`;
  const header = (title: string) => sectionHeader(title, {color: false});
  const one = input.commands.length === 1;
  const steps = [
    `In ${one ? 'the command' : 'each command'} below, replace ${PRIORITY_PLACEHOLDER} with 0 when you cannot go on without the answer, 1 to 3 when you can go on with a default, or 4 when he only needs to know. Unreplaced, it is refused.`,
    "For 1 to 3, add --default 'what you do if he never answers', in your own words.",
    ...(input.previews
      ? [
          'An option had a preview, which a question cannot show. Put what matters from it in a --context.',
        ]
      : []),
    `Run ${one ? 'it' : 'them'}, then go on with whatever does not need the answer.`,
  ];
  return spacedList([
    `The pop-up was sent back: it did not open, and nothing was filed. Questions for Justin go to his inbox with thread ask.`,
    header('WHY'),
    line(
      'A pop-up stops this session until he opens this tab, and nothing in his inbox says that it is waiting.',
    ),
    header('DO THIS INSTEAD'),
    ...steps.map((step, index) => line(`${index + 1}. ${step}`)),
    header('TO FILE IT'),
    ...input.commands.map(line),
  ]);
}

/**
 * What sends this pop-up back, or null when it opens. A pop-up counts as a
 * permission question only when every question in it is one (H5).
 */
export function popupRefusal(input: {
  askCheckOn: boolean;
  /** Whether any other pop-up goes back too (mode `inbox`). */
  inbox: boolean;
  questions: readonly PopupQuestion[];
}): null | {text: string; why: string} {
  const {questions} = input;
  const actions = questions.map(permissionIn);
  if (actions.every((action) => action != null)) {
    return {
      text: renderPopupPermissionRefusal(
        {
          actions,
          askCheckOn: input.askCheckOn,
          commands: questions.map((question) =>
            askCommand(askOf(question), {
              anyway: ANYWAY_PLACEHOLDER,
              priority: '0',
            }),
          ),
        },
        PLAIN_STYLE,
      ),
      why: 'it only asks for a permission no session needs',
    };
  }
  if (!input.inbox) return null;
  return {
    text: renderInboxRefusal({
      commands: questions.map((question) =>
        askCommand(askOf(question), {
          anyway: null,
          priority: PRIORITY_PLACEHOLDER,
        }),
      ),
      previews: questions.some((q) => q.options.some((o) => o.preview)),
    }),
    why: 'questions go to your inbox with thread ask',
  };
}
