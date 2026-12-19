import { useState } from 'react';
import { useUi } from './context';
import { Input, type FieldMessages } from './controls';
import {
  formatLocalDate,
  formatLocalTime,
  localDate,
  localTime,
} from './local-date-time';

type DateTimeFieldProps = FieldMessages & {
  value: string;
  onChangeText: (value: string) => void;
  zone: string;
  invalidLabel: string;
  disabled?: boolean;
  testID?: string;
};

function DateTimeField({
  kind,
  value,
  onChangeText,
  zone,
  invalidLabel,
  label,
  hint,
  error,
  disabled,
  testID,
}: DateTimeFieldProps & { kind: 'date' | 'time' }) {
  const { locale } = useUi();
  const [touched, setTouched] = useState(false);
  const validate = kind === 'date' ? localDate : localTime;
  const format = kind === 'date' ? formatLocalDate : formatLocalTime;
  const formatted = format(value, locale);
  const guidance = [hint, zone, formatted].filter(Boolean).join(' · ');

  return (
    <Input
      label={label}
      hint={guidance}
      error={
        error ??
        (touched && value && !validate(value) ? invalidLabel : undefined)
      }
      entryDirection="ltr"
      value={value}
      onChangeText={onChangeText}
      onBlur={() => setTouched(true)}
      autoCapitalize="none"
      autoCorrect={false}
      editable={!disabled}
      testID={testID}
    />
  );
}

export function DateField(props: DateTimeFieldProps) {
  return <DateTimeField kind="date" {...props} />;
}

export function TimeField(props: DateTimeFieldProps) {
  return <DateTimeField kind="time" {...props} />;
}
