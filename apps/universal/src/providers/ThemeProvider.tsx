import {
  defaultThemePreference,
  resolveTheme,
  type SemanticColors,
  type ThemeName,
  type ThemePreference,
  themes,
} from '@mamoor/ui';
import { UiProvider } from '@mamoor/ui/components';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { useColorScheme } from 'react-native';
import { LocaleProvider, useLocale } from './LocaleProvider';

type ThemeContextValue = {
  preference: ThemePreference;
  theme: ThemeName;
  colors: SemanticColors;
  setPreference: (preference: ThemePreference) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [preference, setPreference] = useState<ThemePreference>(
    defaultThemePreference,
  );
  const theme = resolveTheme(preference, system);
  const value: ThemeContextValue = {
    preference,
    theme,
    colors: themes[theme],
    setPreference,
  };
  return (
    <ThemeContext.Provider value={value}>
      <LocaleProvider>
        <ThemedUi colors={value.colors}>{children}</ThemedUi>
      </LocaleProvider>
    </ThemeContext.Provider>
  );
}

function ThemedUi({
  colors,
  children,
}: {
  colors: SemanticColors;
  children: ReactNode;
}) {
  const { locale } = useLocale();
  return (
    <UiProvider colors={colors} locale={locale}>
      {children}
    </UiProvider>
  );
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme requires ThemeProvider');
  return context;
}
