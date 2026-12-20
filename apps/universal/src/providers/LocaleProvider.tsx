import type { UiDirection, UiLocale } from '@mamoor/ui/components';
import { createContext, useContext, useState, type ReactNode } from 'react';

type LocaleContextValue = {
  locale: UiLocale;
  direction: UiDirection;
  setLocale: (locale: UiLocale) => void;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<UiLocale>('ar');
  return (
    <LocaleContext.Provider
      value={{ locale, setLocale, direction: locale === 'ar' ? 'rtl' : 'ltr' }}
    >
      {children}
    </LocaleContext.Provider>
  );
}

export function useLocale() {
  const context = useContext(LocaleContext);
  if (!context) throw new Error('useLocale requires LocaleProvider');
  return context;
}
