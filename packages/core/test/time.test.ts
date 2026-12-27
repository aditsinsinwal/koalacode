/** The one timestamp check in core: a real UTC time in the exact form, or `null`. Never a guess. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseTime } from '../src/time.ts';

const VALID = '2026-12-26T00:00:00.000Z';

test('a real UTC time in the exact form gives its milliseconds since 1970', () => {
  const rows: [at: string, ms: number][] = [
    ['1970-01-01T00:00:00.000Z', 0],
    ['1970-01-01T00:00:00.001Z', 1],
    ['1969-12-31T23:59:59.999Z', -1],
    [VALID, 1_798_243_200_000],
    ['2024-02-29T12:34:56.789Z', 1_709_210_096_789],
    ['2000-02-29T00:00:00.000Z', 951_782_400_000],
    ['0000-01-01T00:00:00.000Z', -62_167_219_200_000],
    ['0001-01-01T00:00:00.000Z', -62_135_596_800_000],
    ['9999-12-31T23:59:59.999Z', 253_402_300_799_999],
  ];
  for (const [at, ms] of rows) assert.equal(parseTime(at), ms, at);
});

test('any other text gives null', () => {
  const rows: [name: string, at: string][] = [
    ['empty', ''],
    ['a word', 'now'],
    ['30 February', '2026-02-30T00:00:00.000Z'],
    ['29 February, not a leap year', '2026-02-29T00:00:00.000Z'],
    ['29 February 2100', '2100-02-29T00:00:00.000Z'],
    ['31 April', '2026-04-31T00:00:00.000Z'],
    ['day 0', '2026-12-00T00:00:00.000Z'],
    ['month 0', '2026-00-26T00:00:00.000Z'],
    ['month 13', '2026-13-26T00:00:00.000Z'],
    ['hour 24', '2026-12-26T24:00:00.000Z'],
    ['minute 60', '2026-12-26T00:60:00.000Z'],
    ['second 60', '2026-12-31T23:59:60.000Z'],
    ['the date only', '2026-12-26'],
    ['no milliseconds', '2026-12-26T00:00:00Z'],
    ['two decimals', '2026-12-26T00:00:00.00Z'],
    ['four decimals', '2026-12-26T00:00:00.0000Z'],
    ['no zone', '2026-12-26T00:00:00.000'],
    ['a zero offset', '2026-12-26T00:00:00.000+00:00'],
    ['another offset', '2026-12-26T02:00:00.000+02:00'],
    ['a small t', '2026-12-26t00:00:00.000Z'],
    ['a small z', '2026-12-26T00:00:00.000z'],
    ['a space for the T', '2026-12-26 00:00:00.000Z'],
    ['a space before', ` ${VALID}`],
    ['a space after', `${VALID} `],
    ['a newline before', `\n${VALID}`],
    ['a newline after', `${VALID}\n`],
    ['two times', `${VALID}${VALID}`],
    ['the year 10000', '+010000-01-01T00:00:00.000Z'],
    ['a long form of a short year', '+002026-12-26T00:00:00.000Z'],
    ['a year before 0', '-000001-01-01T00:00:00.000Z'],
    ['a five-digit year', '10000-01-01T00:00:00.000Z'],
    ['wide digits', '\uff12\uff10\uff12\uff16-12-26T00:00:00.000Z'],
  ];
  for (const [name, at] of rows) assert.equal(parseTime(at), null, name);
});

test('a value that is not text gives null and never throws', () => {
  const rows: [name: string, at: unknown][] = [
    ['undefined', undefined],
    ['null', null],
    ['a number', 1_798_243_200_000],
    ['zero', 0],
    ['NaN', Number.NaN],
    ['a bigint', 1n],
    ['true', true],
    ['a symbol', Symbol('time')],
    ['a date', new Date(VALID)],
    ['an invalid date', new Date(Number.NaN)],
    ['an object', {}],
    ['an object without a prototype', Object.create(null)],
    ['an object that reads as a time', { toString: () => VALID }],
    ['an object that cannot be read as text', { toString: null, valueOf: null }],
    ['a boxed text', Object(VALID)],
    ['an array holding a time', [VALID]],
    ['a function', () => VALID],
  ];
  for (const [name, at] of rows) assert.equal(parseTime(at), null, name);
});
