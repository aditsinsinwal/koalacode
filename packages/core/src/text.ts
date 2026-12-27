/**
 * KC-106. Makes text that members wrote safe to show to an agent or in a terminal (brief §6).
 *
 * Purity: pure.
 * Reads: only its arguments.
 *
 * It removes ANSI escapes and every invisible character, and cuts what is too long. Every step takes
 * linear time.
 */

/** A whole CSI sequence, any other escape (`ESC ( B`), or the C1 form of a string's introducer. */
const ESCAPE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: this is what removes them
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b[ -/]*[0-~]|[\u0090\u0098\u009d-\u009f]/g;
/** What starts a string sequence: DCS, SOS, PM or APC. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: this is what removes them
const STRING_START = /^(?:\u001b[PX^_]|[\u0090\u0098\u009e\u009f])$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: this is what removes them
const STRING_END = /\u001b\\|\u009c/g;
/** OSC is a string sequence that BEL can end too. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: this is what removes them
const OSC_START = /^(?:\u001b\]|\u009d)$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: this is what removes them
const OSC_END = /\u001b\\|[\u0007\u009c]/g;

const LINE_BREAK = /\r\n|[\r\v\f\u0085\u2028\u2029]/g;
const INVISIBLE = /(?!\n)[\p{C}\p{Default_Ignorable_Code_Point}]/gu;
/** The lookbehind lets it start only once in a run of spaces. */
const SPACES_AT_LINE_END = /(?<! ) +(?=\n|$)/g;

/** Clean text of at most `max` characters, which may have line feeds. */
export function cleanText(text: string, max: number): string {
  return cut(clean(text), max);
}

/** The same on one line: each run of line feeds becomes a space. */
export function cleanLine(text: string, max: number): string {
  return cut(clean(text).replace(/\n+/g, ' '), max);
}

function clean(text: string): string {
  return removeEscapes(text)
    .replace(LINE_BREAK, '\n')
    .replaceAll('\t', ' ')
    .replace(INVISIBLE, '')
    .replace(SPACES_AT_LINE_END, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function removeEscapes(text: string): string {
  const stringEnd = finder(text, STRING_END);
  const oscEnd = finder(text, OSC_END);
  let kept = '';
  let from = 0;
  for (const { 0: found, index } of text.matchAll(ESCAPE)) {
    if (index < from) continue; // Inside a string that is already removed.
    kept += text.slice(from, index);
    from = index + found.length;
    // Without an end, only the introducer goes.
    if (STRING_START.test(found)) from = stringEnd(from) ?? from;
    else if (OSC_START.test(found)) from = oscEnd(from) ?? from;
  }
  return kept + text.slice(from);
}

/**
 * Gives the end of the first match at or after a position. Positions must not go down: it never
 * looks back, so all calls together read the text once.
 */
function finder(text: string, pattern: RegExp): (from: number) => number | undefined {
  const matches = text.matchAll(pattern);
  let next = matches.next();
  return (from) => {
    while (!next.done && next.value.index < from) next = matches.next();
    return next.done ? undefined : next.value.index + next.value[0].length;
  };
}

/** Counts code points, so that it never splits one. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let count = 0;
  let end = 0;
  let lastFit = 0;
  for (const char of text) {
    if (count === max) return `${text.slice(0, lastFit)}…`;
    count += 1;
    end += char.length;
    if (count === max - 1) lastFit = end;
  }
  return text;
}
