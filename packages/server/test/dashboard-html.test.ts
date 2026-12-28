/** KC-130. The template that makes all HTML of the dashboard. No page puts room text in an attribute, so quotes are tested here. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { html, visible } from '../src/dashboard/html.ts';

test('a value is text wherever it stands, and HTML from the template stays as it is', () => {
  const value = `<b a="1" b='2'>&amp;`;
  const safe = '&lt;b a=&quot;1&quot; b=&#39;2&#39;&gt;&amp;amp;';
  const inner = html`<i title="${value}">${value}</i>`;
  assert.equal(inner.text, `<i title="${safe}">${safe}</i>`);
  assert.equal(html`<p>${[inner, value, 7]}</p>`.text, `<p>${inner.text}${safe}7</p>`);
});

test('an object that only looks like HTML is not taken for it', () => {
  const forged = { text: '<b>' } as never;
  assert.throws(() => html`${forged}`);
});

test('invisible characters are left out, and spaces and line breaks stay', () => {
  assert.equal(html`${' a\u202eb\u200b\u0000 \n\tc '}`.text, ' ab \n\tc ');
});

test('a path shows its invisible characters', () => {
  assert.equal(visible('src/\u202ea\u200b.ts'), 'src/\\u{202e}a\\u{200b}.ts');
  assert.equal(visible('src/a\u0301 \u{1f428}.ts'), 'src/a\u0301 \u{1f428}.ts');
});
