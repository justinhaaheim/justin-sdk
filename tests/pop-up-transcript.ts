/**
 * Invented transcript lines of the shape measured on 2026-12-21
 * (home-base-5igc3.123 design): a main-chain assistant record holding an
 * AskUserQuestion tool_use, then only queue-operation and metadata records.
 * Every word here is made up (src/triage CLAUDE.md L2): no real transcript
 * text, question or name. Shared by the SDK's detector tests and triage
 * live's, so both read one shape.
 */

export const POP_UP_TOOL_ID = 'toolu_invented_popup_01';

export const POP_UP_QUESTION = {
  header: 'Lantern',
  multiSelect: false,
  options: [
    {description: 'Keep the brass one.', label: 'Brass'},
    {description: 'Swap in the paper one.', label: 'Paper'},
  ],
  question: 'Which lantern should hang over the porch?',
};

type Line = Record<string, unknown>;

export function userPrompt(at: string, text: string): Line {
  return {
    isSidechain: false,
    message: {content: text, role: 'user'},
    timestamp: at,
    type: 'user',
  };
}

export function assistantText(at: string, text: string): Line {
  return {
    isSidechain: false,
    message: {
      content: [{text, type: 'text'}],
      role: 'assistant',
      stop_reason: 'tool_use',
    },
    timestamp: at,
    type: 'assistant',
  };
}

export function toolUse(
  at: string,
  id: string,
  name: string,
  input: unknown,
  sidechain = false,
): Line {
  return {
    isSidechain: sidechain,
    message: {
      content: [{id, input, name, type: 'tool_use'}],
      role: 'assistant',
    },
    timestamp: at,
    type: 'assistant',
  };
}

export function askUserQuestion(
  at: string,
  id = POP_UP_TOOL_ID,
  sidechain = false,
): Line {
  return toolUse(
    at,
    id,
    'AskUserQuestion',
    {questions: [POP_UP_QUESTION]},
    sidechain,
  );
}

export function toolResult(at: string, id: string, text = 'done'): Line {
  return {
    isSidechain: false,
    message: {
      content: [{content: text, tool_use_id: id, type: 'tool_result'}],
      role: 'user',
    },
    timestamp: at,
    toolUseResult: {stdout: text},
    type: 'user',
  };
}

export function stopMark(at: string): Line {
  return {
    isSidechain: false,
    subtype: 'turn_duration',
    timestamp: at,
    type: 'system',
  };
}

/** The records measured after the open call: queue operations and metadata, never activity. */
export function afterPopUp(at: string): Line[] {
  return [
    {operation: 'enqueue', timestamp: at, type: 'queue-operation'},
    {operation: 'remove', timestamp: at, type: 'queue-operation'},
    {lastPrompt: 'an invented prompt', type: 'last-prompt'},
    {customTitle: 'Invented title', type: 'custom-title'},
    {mode: 'default', type: 'mode'},
    {permissionMode: 'default', type: 'permission-mode'},
  ];
}

/** The measured shape, from a prompt to the open pop-up and what followed it. */
export function popUpTranscript(
  start: string,
  askedAt: string,
  after: string,
): Line[] {
  return [
    userPrompt(start, 'Hang a lantern over the porch.'),
    assistantText(start, 'I will ask which one.'),
    askUserQuestion(askedAt),
    ...afterPopUp(after),
  ];
}

export function jsonl(lines: readonly Line[]): string {
  return `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`;
}
