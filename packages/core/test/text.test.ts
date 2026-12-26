/** KC-106. What `cleanText` and `cleanLine` remove, keep and cut. All data is made up. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cleanLine, cleanText } from '../src/text.ts';

const ESC = '\u001b';
const BEL = '\u0007';
const ST = '\u009c';
const MAX = 1_000;

type Case = readonly [name: string, input: string, expected: string];

function check(cases: readonly Case[]): void {
  for (const [name, input, expected] of cases) {
    assert.equal(cleanText(input, MAX), expected, name);
  }
}

test('plain text stays as it is', () => {
  for (const text of [
    '',
    'a',
    'two words',
    'a\nb',
    'a\n\nb',
    'naïve 日本語 שלום 😀',
    '| - # ` $',
  ]) {
    assert.equal(cleanText(text, MAX), text);
  }
});

test('ANSI control sequences are removed whole', () => {
  check([
    ['colour', `a${ESC}[1;31mred${ESC}[0mb`, 'aredb'],
    ['private parameter', `a${ESC}[?25lb`, 'ab'],
    ['colon parameters', `a${ESC}[38:2:1:2:3mb`, 'ab'],
    ['intermediate byte', `a${ESC}[0 qb`, 'ab'],
    ['final byte that is not a letter', `a${ESC}[3~b`, 'ab'],
    ['no parameters', `a${ESC}[Hb`, 'ab'],
    ['C1 form', 'a\u009b31mred\u009b0mb', 'aredb'],
  ]);
});

test('ANSI string sequences are removed with their content', () => {
  check([
    ['OSC ended by BEL', `a${ESC}]0;title${BEL}b`, 'ab'],
    ['OSC ended by ESC \\', `a${ESC}]0;title${ESC}\\b`, 'ab'],
    ['OSC ended by the C1 terminator', `a${ESC}]0;title${ST}b`, 'ab'],
    ['C1 OSC', `a\u009d0;title${BEL}b\u009d0;title${ST}c`, 'abc'],
    ['link', `${ESC}]8;;https://example.test${ESC}\\shown${ESC}]8;;${ESC}\\`, 'shown'],
    ['DCS', `a${ESC}Phidden${ESC}\\b\u0090hidden${ST}c`, 'abc'],
    ['SOS', `a${ESC}Xhidden${ESC}\\b\u0098hidden${ST}c`, 'abc'],
    ['PM', `a${ESC}^hidden${ESC}\\b\u009ehidden${ST}c`, 'abc'],
    ['APC', `a${ESC}_hidden${ESC}\\b\u009fhidden${ST}c`, 'abc'],
    ['two in a row', `a${ESC}]0;x${BEL}b${ESC}]0;y${BEL}c`, 'abc'],
  ]);
});

test('an unterminated string sequence loses only its introducer', () => {
  check([
    ['OSC', `a${ESC}]0;the rest\nstays`, 'a0;the rest\nstays'],
    ['C1 OSC', 'a\u009d0;the rest', 'a0;the rest'],
    ['DCS', `a${ESC}Pthe rest`, 'athe rest'],
    ['SOS', `a${ESC}Xthe rest`, 'athe rest'],
    ['PM', `a${ESC}^the rest`, 'athe rest'],
    ['APC', `a${ESC}_the rest`, 'athe rest'],
    ['C1 DCS', 'a\u0090the rest', 'athe rest'],
    ['one ended, one not', `a${ESC}]0;x${BEL}b${ESC}]0;y`, 'ab0;y'],
    ['other sequences after it still go', `a${ESC}]0;x ${ESC}[31mred`, 'a0;x red'],
    ['at the very end', `a${ESC}]`, 'a'],
  ]);
});

test('two-character escapes and a lone ESC are removed', () => {
  check([
    ['save and restore', `a${ESC}7b${ESC}8c`, 'abc'],
    ['reset', `a${ESC}cb`, 'ab'],
    ['reverse index', `a${ESC}Mb`, 'ab'],
    ['keypad', `a${ESC}=b${ESC}>c`, 'abc'],
    ['stray terminator', `a${ESC}\\b`, 'ab'],
    ['ESC at the end', `a${ESC}`, 'a'],
  ]);
});

test('longer escapes are removed whole', () => {
  check([
    ['character set', `a${ESC}(Bb`, 'ab'],
    ['alignment test', `a${ESC}#8b`, 'ab'],
    ['two intermediates', `a${ESC}$(Cb`, 'ab'],
  ]);
});

test('every kind of line break becomes one line feed', () => {
  for (const br of ['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029']) {
    assert.equal(cleanText(`a${br}b`, MAX), 'a\nb', JSON.stringify(br));
    assert.equal(cleanText(`a${br}${br}b`, MAX), 'a\n\nb', JSON.stringify(br));
    assert.equal(cleanLine(`a${br}b`, MAX), 'a b', JSON.stringify(br));
  }
  assert.equal(cleanText('a\n\rb', MAX), 'a\n\nb');
});

test('a tab becomes one space', () => {
  assert.equal(cleanText('a\tb\t\tc', MAX), 'a b  c');
  assert.equal(cleanText('a\t\nb', MAX), 'a\nb');
});

test('control, format, private, unassigned and ignorable characters are removed', () => {
  const hidden = {
    NUL: '\u0000',
    BEL,
    backspace: '\b',
    DEL: '\u007f',
    'C1 control': '\u0084',
    'soft hyphen': '\u00ad',
    'zero-width space': '\u200b',
    'zero-width non-joiner': '\u200c',
    'zero-width joiner': '\u200d',
    'left-to-right mark': '\u200e',
    'right-to-left mark': '\u200f',
    'Arabic letter mark': '\u061c',
    embedding: '\u202a',
    'pop directional': '\u202c',
    'right-to-left override': '\u202e',
    'word joiner': '\u2060',
    isolate: '\u2066',
    'pop isolate': '\u2069',
    'byte order mark': '\ufeff',
    'tag character': '\u{e0041}',
    'lone high surrogate': '\ud83d',
    'lone low surrogate': '\ude00',
    'private use': '\ue000',
    'private use, plane 16': '\u{10fffd}',
    unassigned: '\u0378',
    noncharacter: '\uffff',
    'combining grapheme joiner': '\u034f',
    'Hangul filler': '\u3164',
    'halfwidth Hangul filler': '\uffa0',
    'Hangul choseong filler': '\u115f',
    'variation selector': '\ufe0f',
    'variation selector supplement': '\u{e0100}',
  };
  for (const [name, char] of Object.entries(hidden)) {
    assert.equal(cleanText(`a${char}b${char}`, MAX), 'ab', name);
    assert.equal(cleanLine(`${char}a${char}b`, MAX), 'ab', name);
  }
  assert.equal(cleanText('\ude00\ud83d', MAX), '', 'surrogates in the wrong order');
});

test('spaces at line ends go, spaces inside and at line starts stay', () => {
  assert.equal(cleanText('a  \n  b   c \nd', MAX), 'a\n  b   c\nd');
});

test('three or more line feeds become two', () => {
  assert.equal(cleanText('a\n\n\nb\n\n\n\n\n\nc', MAX), 'a\n\nb\n\nc');
  assert.equal(cleanText('a\n \n\t\n  \nb', MAX), 'a\n\nb', 'lines of spaces are empty');
  assert.equal(
    cleanText('a\n\u200b\n\u202e\nb', MAX),
    'a\n\nb',
    'so are lines of hidden characters',
  );
  assert.equal(
    cleanText('a \u200b\nb', MAX),
    'a\nb',
    'a hidden character does not protect a space',
  );
});

test('both ends are trimmed, and text with nothing visible is empty', () => {
  assert.equal(cleanText(' \n\n a \n\n ', MAX), 'a');
  assert.equal(cleanText('\u200b \u200b a', MAX), 'a');
  for (const text of ['', ' ', '\n\n', '\t', '\u200b\u202e', `${ESC}[0m`, `${ESC}]0;x${BEL}`]) {
    assert.equal(cleanText(text, MAX), '', JSON.stringify(text));
    assert.equal(cleanLine(text, MAX), '', JSON.stringify(text));
  }
});

test('text over the limit is cut to the limit, the mark included', () => {
  assert.equal(cleanText('abcd', 4), 'abcd');
  assert.equal(cleanText('abcde', 4), 'abc…');
  assert.equal(cleanText('ab cd', 4), 'ab …');
  assert.equal(cleanText('ab', 1), '…');
  assert.equal(cleanText('a\nbcd', 4), 'a\nb…');
  assert.equal(cleanText('  abcd\u200b  ', 4), 'abcd', 'counted after cleaning');
  assert.equal(cleanText(`${ESC}[31mabcd`, 4), 'abcd', 'counted after cleaning');
});

test('the limit counts code points and never splits one', () => {
  assert.equal(cleanText('😀😀😀', 3), '😀😀😀');
  assert.equal(cleanText('😀😀😀😀', 3), '😀😀…');
  assert.equal(cleanText('ab😀😀', 3), 'ab…');
  assert.equal(cleanText('ab😀cd', 4), 'ab😀…');
  assert.equal(cleanLine('😀😀😀😀', 3), '😀😀…');
});

test('cleanLine turns each run of line feeds into one space, before the cut', () => {
  assert.equal(cleanLine('a\nb\n\nc\r\n\r\n\r\nd', MAX), 'a b c d');
  assert.equal(cleanLine('a \n b', MAX), 'a  b');
  assert.equal(cleanLine('\na\n', MAX), 'a');
  assert.equal(cleanLine('a\n\nbc', 4), 'a bc');
  assert.equal(cleanLine('a\n\nbcd', 4), 'a b…');
});

const PARTS = [
  'a',
  ' ',
  '\n',
  '\r',
  '\t',
  '…',
  '😀',
  '\ud83d',
  '\ude00',
  '\u200b',
  '\u202e',
  '\u2028',
  '\u00a0',
  ESC,
  `${ESC}[`,
  `${ESC}]`,
  `${ESC}\\`,
  '31m',
  BEL,
  ST,
  '\u009b',
  '\u009d',
  '[',
  ']',
];

test('cleaning twice changes nothing, and nothing hidden is left', () => {
  // A fixed sequence, so a failure can be repeated.
  let seed = 106;
  const next = (below: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * below);
  };
  for (let round = 0; round < 5_000; round += 1) {
    const text = Array.from({ length: next(14) }, () => PARTS[next(PARTS.length)]).join('');
    const max = 1 + next(12);
    for (const clean of [cleanText, cleanLine]) {
      const once = clean(text, max);
      const label = `${clean.name}(${JSON.stringify(text)}, ${max})`;
      assert.equal(clean(once, max), once, label);
      assert.ok([...once].length <= max, label);
      assert.doesNotMatch(
        once.replaceAll('\n', ''),
        /[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u,
        label,
      );
      assert.doesNotMatch(once, / \n|\n{3}/, label);
      if (clean === cleanLine) assert.ok(!once.includes('\n'), label);
    }
  }
});

test('hostile text of 100,000 characters takes linear time', () => {
  const fill = (part: string): string => part.repeat(Math.ceil(100_000 / part.length));
  const inputs = {
    'unterminated OSC': fill(`${ESC}]`),
    'unterminated C1 OSC': fill('\u009d'),
    'unterminated strings of every kind': fill(`${ESC}P${ESC}X${ESC}^${ESC}_${ESC}]`),
    'DCS openings with OSC endings': fill(`${ESC}P${BEL}`),
    'CSI openings': fill(`${ESC}[`),
    'CSI without an end': `${ESC}[${fill('1;')}`,
    'CSI intermediates without an end': `${ESC}[${fill(' ')}\n`,
    'lone ESC': fill(ESC),
    'inner spaces': `a${fill(' ')}b`,
    'spaces between line feeds': fill('  \n'),
    'line feeds': `a${fill('\n')}b`,
    'line feeds and spaces': `a${fill('\n ')}b`,
    'carriage returns': fill('\r'),
    'lone surrogates': fill('\ud83d'),
    'zero-width characters': `a${fill('\u200b')}b`,
    'characters outside the BMP': fill('😀'),
  };
  for (const [name, input] of Object.entries(inputs)) {
    for (const clean of [cleanText, cleanLine]) {
      const start = performance.now();
      clean(input, 100);
      const took = performance.now() - start;
      assert.ok(took < 1_000, `${clean.name}, ${name}: ${Math.round(took)} ms`);
    }
  }
});
