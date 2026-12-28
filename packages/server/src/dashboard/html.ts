/**
 * KC-130. Pure. The one place where text becomes HTML (D-124, 10).
 *
 * Reads: only its arguments.
 */
class Html {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

/** Only `html` makes one, so its text is safe. */
export type { Html };

type Value = string | number | Html | readonly Value[];

const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** They could turn the text around them, or hide something in it. */
const INVISIBLE = /(?![\n\t])[\p{C}\p{Default_Ignorable_Code_Point}]/gu;

const escapeText = (text: string): string =>
  text.replace(INVISIBLE, '').replace(/[&<>"']/g, (character) => ENTITIES[character] ?? '');

/** Writes invisible characters out, such as `\u{200b}`. Without them, one path could pass for another. */
export const visible = (text: string): string =>
  text.replace(INVISIBLE, (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`);

function write(value: Value): string {
  if (value instanceof Html) return value.text;
  return typeof value === 'object' ? value.map(write).join('') : escapeText(String(value));
}

/** A template tag. It escapes every value that isn't HTML it made itself. Attributes need their quotes. */
export function html(parts: TemplateStringsArray, ...values: Value[]): Html {
  const [first = '', ...rest] = parts;
  return new Html(first + rest.map((part, index) => write(values[index] ?? '') + part).join(''));
}
