export const fontFamilies = {
  ar: {
    body: 'Tajawal_400Regular',
    control: 'Tajawal_500Medium',
    subheading: 'Tajawal_500Medium',
    heading: 'Tajawal_700Bold',
  },
  en: {
    body: 'Poppins_400Regular',
    control: 'Poppins_500Medium',
    subheading: 'Poppins_600SemiBold',
    heading: 'Poppins_700Bold',
  },
} as const;

export type FontLanguage = keyof typeof fontFamilies;
export type FontRole = keyof (typeof fontFamilies)['ar'];
export type FontStatus = 'loading' | 'ready' | 'fallback';

export function resolveFontStatus(
  loaded: boolean,
  error: Error | null | undefined,
): FontStatus {
  if (error) return 'fallback';
  return loaded ? 'ready' : 'loading';
}

export function fontFamily(
  language: FontLanguage,
  role: FontRole,
  status: FontStatus,
): string | undefined {
  return status === 'ready' ? fontFamilies[language][role] : undefined;
}
