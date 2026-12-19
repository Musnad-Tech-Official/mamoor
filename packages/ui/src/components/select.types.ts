import type { FieldMessages } from './controls';

export type SelectOption = {
  value: string;
  label: string;
};

export type SelectProps = FieldMessages & {
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder: string;
  disabled?: boolean;
  testID?: string;
};
