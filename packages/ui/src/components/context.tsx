import { createContext, useContext, type ReactNode, type Ref } from 'react';
import { Platform, Text, type TextProps } from 'react-native';
import { themes, type SemanticColors } from '../tokens/colors';
import { typeScale } from '../tokens/scale';
import {
  fontFamily,
  type FontLanguage,
  type FontRole,
  type FontStatus,
} from '../typography/fonts';

export type UiLocale = FontLanguage;
export type UiDirection = 'ltr' | 'rtl';

type UiContextValue = {
  colors: SemanticColors;
  locale: UiLocale;
  direction: UiDirection;
};

const UiContext = createContext<UiContextValue>({
  colors: themes.light,
  locale: 'ar',
  direction: 'rtl',
});
const UiFontContext = createContext<FontStatus>('loading');

export function UiProvider({
  colors,
  locale,
  children,
}: {
  colors: SemanticColors;
  locale: UiLocale;
  children: ReactNode;
}) {
  return (
    <UiContext.Provider
      value={{ colors, locale, direction: locale === 'ar' ? 'rtl' : 'ltr' }}
    >
      {children}
    </UiContext.Provider>
  );
}

export function UiFontProvider({
  status,
  children,
}: {
  status: FontStatus;
  children: ReactNode;
}) {
  return (
    <UiFontContext.Provider value={status}>{children}</UiFontContext.Provider>
  );
}

export function useUi() {
  return useContext(UiContext);
}

export function useUiFontStatus() {
  return useContext(UiFontContext);
}

export function useUiText(fontRole: FontRole) {
  const { direction, locale } = useUi();
  const status = useUiFontStatus();
  return {
    fontFamily: fontFamily(locale, fontRole, status),
    textAlign: direction === 'rtl' ? ('right' as const) : ('left' as const),
    writingDirection: direction,
  };
}

export function webDirection(direction: UiDirection) {
  return Platform.OS === 'web' ? { dir: direction } : {};
}

export function UiText({
  kind = 'body',
  tone = 'text',
  style,
  ref,
  ...props
}: TextProps & {
  kind?: keyof typeof typeScale;
  tone?: keyof SemanticColors;
  ref?: Ref<Text>;
}) {
  const { colors, locale, direction } = useUi();
  const fontRole =
    kind === 'heading1'
      ? 'heading'
      : kind === 'heading2' || kind === 'heading3'
        ? 'subheading'
        : 'body';
  const typography = useUiText(fontRole);
  // React Native Web otherwise renders every header as an h1.
  const headingLevel =
    Platform.OS === 'web' && props.accessibilityRole === 'header'
      ? { 'aria-level': kind === 'heading3' ? 3 : kind === 'heading2' ? 2 : 1 }
      : {};
  return (
    <Text
      ref={ref}
      {...headingLevel}
      {...webDirection(direction)}
      accessibilityLanguage={locale}
      style={[
        typography,
        { color: colors[tone], fontSize: typeScale[kind] },
        style,
      ]}
      {...props}
    />
  );
}
