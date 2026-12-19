import { useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, View } from 'react-native';
import { control, radii, spacing } from '../tokens/scale';
import { UiText, useUi } from './context';
import { Field, useField } from './controls';
import type { SelectProps } from './select.types';

export function Select({
  label,
  hint,
  error,
  value,
  onChange,
  options,
  placeholder,
  disabled,
  testID,
}: SelectProps) {
  const { colors, direction, locale } = useUi();
  const [open, setOpen] = useState(false);
  const expanded = open && !disabled;
  const current =
    options.find((option) => option.value === value)?.label ?? placeholder;
  const { controlProps, ...field } = useField({ label, hint, error });

  return (
    <Field label={label} hint={hint} error={error} {...field}>
      <Pressable
        {...controlProps}
        testID={testID}
        accessibilityLanguage={locale}
        accessibilityRole="combobox"
        accessibilityState={{ disabled, expanded }}
        accessibilityValue={{ text: current }}
        disabled={disabled}
        onPress={() => setOpen(!open)}
        style={[
          styles.control,
          {
            direction,
            backgroundColor: disabled ? colors.background : colors.surface,
            borderColor: colors.border,
          },
        ]}
      >
        <UiText>{current}</UiText>
      </Pressable>
      {expanded ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={label}
          style={styles.options}
        >
          {options.map((option) => {
            const checked = value === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityState={{ checked }}
                onPress={() => {
                  setOpen(false);
                  onChange(option.value);
                  AccessibilityInfo.announceForAccessibility(option.label);
                }}
                style={[
                  styles.control,
                  {
                    direction,
                    backgroundColor: checked ? colors.action : colors.surface,
                    borderColor: colors.border,
                  },
                ]}
              >
                <UiText tone={checked ? 'onAction' : 'text'}>
                  {option.label}
                </UiText>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </Field>
  );
}

const styles = StyleSheet.create({
  control: {
    borderRadius: radii[1],
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: control.height,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
  },
  options: { gap: spacing[0] },
});
