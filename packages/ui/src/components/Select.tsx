import { useState } from 'react';
import { control, radii, spacing, typeScale } from '../tokens/scale';
import { useUi, useUiText } from './context';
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
  const typography = useUiText('control');
  const [focused, setFocused] = useState(false);
  const { controlProps, ...field } = useField({ label, hint, error });
  const selected = options.findIndex((option) => option.value === value);

  return (
    <Field label={label} hint={hint} error={error} {...field}>
      <select
        aria-labelledby={controlProps['aria-labelledby']}
        aria-describedby={controlProps['aria-describedby']}
        aria-invalid={controlProps['aria-invalid']}
        data-testid={testID}
        dir={direction}
        lang={locale}
        disabled={disabled}
        value={selected}
        onChange={(event) => {
          const option = options[Number(event.currentTarget.value)];
          if (option) onChange(option.value);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          backgroundColor: disabled ? colors.background : colors.surface,
          color: disabled ? colors.secondaryText : colors.text,
          border: '1px solid ' + colors.border,
          borderRadius: radii[1],
          outline: focused ? '2px solid ' + colors.focus : undefined,
          outlineOffset: 2,
          fontFamily: typography.fontFamily,
          fontSize: typeScale.body + 'px',
          minHeight: control.height,
          maxWidth: '100%',
          paddingBlock: spacing[1],
          paddingInline: spacing[3],
        }}
      >
        <option value={-1} disabled>
          {placeholder}
        </option>
        {options.map((option, index) => (
          <option key={option.value} value={index}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}
