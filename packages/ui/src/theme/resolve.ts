import { themes, type ThemeName } from '../tokens/colors';

export type ThemePreference = ThemeName | 'system';
export const defaultThemePreference: ThemePreference = 'system';

export function resolveTheme(
  preference: ThemePreference,
  system: unknown,
): ThemeName {
  if (preference !== 'system') return preference;
  return system === 'dark' ? 'dark' : 'light';
}

export function resolveColors(preference: ThemePreference, system: unknown) {
  return themes[resolveTheme(preference, system)];
}
