import * as React from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { LOCALES, LocaleSetter, type Locale } from '../lib/i18n';

/** Patient portal language (English / Hindi). Native select: works with every screen reader. */
export function LanguageSwitcher({ className }: { className?: string }) {
  const t = useTranslations('language');
  const locale = useLocale() as Locale;
  const setLocale = React.useContext(LocaleSetter);
  const id = React.useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-xs font-semibold text-gray-700">
        {t('label')}
      </label>
      <select
        id={id}
        value={locale}
        onChange={(e) => setLocale(e.target.value as Locale)}
        className="mt-1 w-full min-h-[44px] rounded-xl border border-gray-400 bg-white px-3 text-sm text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
      >
        {LOCALES.map((l) => (
          <option key={l} value={l} lang={l}>
            {t(l)}
          </option>
        ))}
      </select>
    </div>
  );
}
