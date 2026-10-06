import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import en from '../messages/en.json';
import hi from '../messages/hi.json';
import { LocaleSetter, MESSAGES, localeFromCookie, type Locale } from '../lib/i18n';
import { LanguageSwitcher } from '../components/LanguageSwitcher';

type Tree = { [k: string]: string | Tree };
const keys = (o: Tree, prefix = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    k === '_meta' ? [] : typeof v === 'string' ? [prefix + k] : keys(v, `${prefix}${k}.`),
  );

describe('patient-portal messages (8.11)', () => {
  it('English and Hindi have exactly the same keys', () => {
    expect(keys(hi as unknown as Tree).sort()).toEqual(keys(en as unknown as Tree).sort());
  });

  it('the Hindi draft stays flagged for human review until a translator signs it off (brief §4.8)', () => {
    expect(hi._meta.needsReview).toBe(true);
    expect(hi._meta.reviewedBy).toBeNull();
  });

  it('every message is valid ICU in both languages', () => {
    const args = { count: 2, who: 'X', when: 'Y', hospital: 'Z' };
    for (const locale of ['en', 'hi'] as const) {
      const t = createTranslator({ locale, messages: MESSAGES[locale] });
      for (const k of keys(MESSAGES[locale] as unknown as Tree)) {
        expect(() => t(k as never, args as never), `${locale}:${k}`).not.toThrow();
      }
    }
  });

  it('reads only known locales from the preference cookie', () => {
    expect(localeFromCookie('a=1; mv_locale=hi')).toBe('hi');
    expect(localeFromCookie('mv_locale=fr')).toBe('en');
    expect(localeFromCookie(undefined)).toBe('en');
  });
});

describe('LanguageSwitcher', () => {
  function Harness() {
    const [locale, setLocale] = React.useState<Locale>('en');
    return (
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="Asia/Kolkata">
        <LocaleSetter.Provider value={setLocale}>
          <LanguageSwitcher />
        </LocaleSetter.Provider>
      </NextIntlClientProvider>
    );
  }

  it('switches the UI to Hindi in place', async () => {
    render(<Harness />);
    await userEvent.selectOptions(screen.getByLabelText('Language'), 'hi');
    expect(screen.getByLabelText('भाषा')).toBeTruthy();
  });
});
