import * as React from 'react';
import en from '../messages/en.json';
import hi from '../messages/hi.json';

// Patient-facing text is translatable (brief §6 Phase 8.11): English + Hindi message files,
// next-intl in the pages router. The clinician UI stays English for now. The chosen language
// is a plain preference cookie (not personal or auth data), so the server renders the same
// language the browser shows.

export const LOCALES = ['en', 'hi'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';
const COOKIE = 'mv_locale';

export const MESSAGES: Record<Locale, typeof en> = { en, hi: hi as unknown as typeof en };

export function localeFromCookie(cookieHeader: string | undefined | null): Locale {
  const m = (cookieHeader ?? '').match(/(?:^|;\s*)mv_locale=(en|hi)(?:;|$)/);
  return (m?.[1] as Locale | undefined) ?? DEFAULT_LOCALE;
}

export function rememberLocale(locale: Locale): void {
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

export const LocaleSetter = React.createContext<(l: Locale) => void>(() => undefined);
