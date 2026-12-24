import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// #48 AC-4: the two Donate texts exist in every language and are translated.
type Options = { donate?: string; donateOpens?: string };
const options = (tag: string) => (JSON.parse(readFileSync(new URL(`./text/locales/${tag}.json`, import.meta.url), 'utf8')) as { options: Options }).options;
const en = options('en');

describe('Donate texts', () => {
  it('are the English of the spec', () => {
    expect([en.donate, en.donateOpens]).toEqual(['Donate', '(opens buycoffee.to in a new tab)']);
  });
  it.each(['pl', 'de', 'es', 'ja'])('are translated in %s', (tag) => {
    const { donate, donateOpens } = options(tag);
    expect(donate).toBeTruthy();
    expect(donate).not.toBe(en.donate);
    expect(donateOpens).toContain('buycoffee.to');
    expect(donateOpens).not.toBe(en.donateOpens);
  });
});
