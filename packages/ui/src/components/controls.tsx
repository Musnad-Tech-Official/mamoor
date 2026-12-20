import { useId, useState, type ReactNode } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type PressableProps,
  type TextInputProps,
} from 'react-native';
import { control, radii, spacing, typeScale } from '../tokens/scale';
import {
  UiText,
  useUi,
  useUiText,
  webDirection,
  type UiDirection,
} from './context';

type ButtonVariant = 'primary' | 'secondary' | 'destructive';

type ButtonActionProps = Pick<
  PressableProps,
  'onPress' | 'testID' | 'disabled' | 'accessibilityHint' | 'accessibilityState'
> & {
  variant?: ButtonVariant;
  busy?: boolean;
  busyLabel?: string;
  currentPage?: boolean;
};

function ButtonControl({
  label,
  icon,
  variant = 'primary',
  busy = false,
  disabled = false,
  busyLabel,
  currentPage,
  accessibilityState,
  ...props
}: ButtonActionProps & { label: string; icon?: ReactNode }) {
  const { colors, direction, locale } = useUi();
  const typography = useUiText('control');
  const [focused, setFocused] = useState(false);
  const blocked = disabled || busy;
  const foreground = blocked
    ? colors.secondaryText
    : {
        primary: colors.onAction,
        secondary: colors.text,
        destructive: colors.onAttendance,
      }[variant];
  const background = blocked
    ? colors.background
    : {
        primary: colors.action,
        secondary: colors.surface,
        destructive: colors.absent,
      }[variant];

  return (
    <Pressable
      {...props}
      {...webDirection(direction)}
      {...(Platform.OS === 'web' && currentPage
        ? { 'aria-current': 'page' }
        : {})}
      accessibilityRole="button"
      accessibilityLanguage={locale}
      accessibilityLabel={busy && busyLabel ? busyLabel : label}
      accessibilityState={{ ...accessibilityState, disabled: blocked, busy }}
      disabled={blocked}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        styles.button,
        {
          direction,
          backgroundColor: background,
          borderColor:
            variant === 'secondary' || blocked ? colors.border : background,
        },
        pressed && !blocked && styles.pressed,
        focused &&
          Platform.OS === 'web' && {
            outlineColor: colors.focus,
            outlineStyle: 'solid',
            outlineWidth: 2,
            outlineOffset: 2,
          },
      ]}
    >
      {busy && (icon || !busyLabel) ? (
        <UiText aria-hidden style={{ color: foreground }}>
          …
        </UiText>
      ) : null}
      {icon ? (
        <View aria-hidden importantForAccessibility="no-hide-descendants">
          {icon}
        </View>
      ) : (
        <UiText
          style={[
            typography,
            { color: foreground, flexShrink: 1, textAlign: 'center' },
          ]}
        >
          {busy && busyLabel ? busyLabel : label}
        </UiText>
      )}
    </Pressable>
  );
}

export function Button(props: ButtonActionProps & { label: string }) {
  return <ButtonControl {...props} />;
}

export function IconButton({
  accessibilityLabel,
  ...props
}: ButtonActionProps & { accessibilityLabel: string; icon: ReactNode }) {
  return <ButtonControl label={accessibilityLabel} {...props} />;
}

export type FieldMessages = {
  label: string;
  hint?: string;
  error?: string;
};

export function useField({ label, hint, error }: FieldMessages) {
  const id = useId();
  return {
    labelId: id + '-label',
    hintId: id + '-hint',
    errorId: id + '-error',
    controlProps: {
      accessibilityLabel: label,
      accessibilityHint:
        Platform.OS === 'web'
          ? undefined
          : [hint, error].filter(Boolean).join(' ') || undefined,
      ...(Platform.OS === 'web'
        ? {
            'aria-labelledby': id + '-label',
            'aria-describedby':
              [hint && id + '-hint', error && id + '-error']
                .filter(Boolean)
                .join(' ') || undefined,
            'aria-invalid': Boolean(error),
          }
        : {}),
    },
  };
}

export function Field({
  label,
  hint,
  error,
  labelId,
  hintId,
  errorId,
  children,
}: FieldMessages &
  Pick<ReturnType<typeof useField>, 'labelId' | 'hintId' | 'errorId'> & {
    children: ReactNode;
  }) {
  return (
    <View style={styles.field}>
      <UiText nativeID={labelId}>{label}</UiText>
      {children}
      {hint ? (
        <UiText nativeID={hintId} kind="secondary" tone="secondaryText">
          {hint}
        </UiText>
      ) : null}
      {error ? (
        <UiText
          nativeID={errorId}
          kind="secondary"
          accessibilityLiveRegion="polite"
          style={styles.fieldError}
        >
          {error}
        </UiText>
      ) : null}
    </View>
  );
}

type InputProps = TextInputProps &
  FieldMessages & { entryDirection?: UiDirection };

export function Input({
  label,
  hint,
  error,
  style,
  onFocus,
  onBlur,
  entryDirection,
  ...props
}: InputProps) {
  const { colors, direction, locale } = useUi();
  const typography = useUiText('body');
  const [focused, setFocused] = useState(false);
  const { controlProps, ...field } = useField({ label, hint, error });
  return (
    <Field label={label} hint={hint} error={error} {...field}>
      <TextInput
        {...props}
        {...controlProps}
        {...webDirection(entryDirection ?? direction)}
        accessibilityLanguage={locale}
        accessibilityState={{
          ...props.accessibilityState,
          disabled: props.editable === false,
        }}
        placeholderTextColor={colors.secondaryText}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        style={[
          styles.input,
          typography,
          entryDirection && {
            writingDirection: entryDirection,
            textAlign: direction === 'rtl' ? 'right' : 'left',
          },
          {
            backgroundColor:
              props.editable === false ? colors.background : colors.surface,
            color: colors.text,
            borderColor: colors.border,
          },
          focused && { borderColor: colors.focus, borderWidth: 2 },
          focused &&
            Platform.OS === 'web' && {
              outlineColor: colors.focus,
              outlineStyle: 'solid',
              outlineWidth: 2,
              outlineOffset: 2,
            },
          style,
        ]}
      />
    </Field>
  );
}

export function Search({
  label,
  value,
  onChangeText,
  onSubmit,
  onClear,
  submitLabel,
  clearLabel,
  resultsLabel,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
  submitLabel: string;
  clearLabel: string;
  resultsLabel?: string;
}) {
  const { direction } = useUi();
  return (
    <View {...webDirection(direction)} style={[styles.field, { direction }]}>
      <Input
        label={label}
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        returnKeyType="search"
      />
      <View style={styles.actions}>
        <Button label={submitLabel} onPress={onSubmit} />
        <Button
          label={clearLabel}
          onPress={onClear}
          variant="secondary"
          disabled={!value}
        />
      </View>
      {resultsLabel != null ? (
        <UiText accessibilityLiveRegion="polite" role="status">
          {resultsLabel}
        </UiText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderRadius: radii[1],
    borderWidth: 1,
    flexDirection: 'row',
    gap: spacing[1],
    justifyContent: 'center',
    maxWidth: '100%',
    minHeight: control.touchTarget,
    minWidth: control.touchTarget,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
  },
  pressed: { opacity: 0.88 },
  field: { gap: spacing[1] },
  fieldError: { fontWeight: '700' },
  input: {
    borderRadius: radii[1],
    borderWidth: 1,
    fontSize: typeScale.body,
    minHeight: control.height,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
  },
  actions: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing[1],
  },
});
