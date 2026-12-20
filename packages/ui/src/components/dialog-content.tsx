import type { ReactNode, Ref } from 'react';
import { StyleSheet, View, type Text } from 'react-native';
import { spacing } from '../tokens/scale';
import { Button } from './controls';
import { UiText, useUi, webDirection } from './context';

export type DialogProps = {
  visible: boolean;
  title: string;
  consequence: string;
  cancelLabel: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy?: boolean;
  busyLabel?: string;
  destructive?: boolean;
  children?: ReactNode;
};

export function DialogContent({
  title,
  consequence,
  cancelLabel,
  confirmLabel,
  onCancel,
  onConfirm,
  busy,
  busyLabel,
  destructive,
  children,
  titleId,
  consequenceId,
  titleRef,
}: Omit<DialogProps, 'visible'> & {
  titleId?: string;
  consequenceId?: string;
  titleRef?: Ref<Text>;
}) {
  const { direction } = useUi();
  return (
    <View {...webDirection(direction)} style={[styles.body, { direction }]}>
      <UiText
        kind="heading2"
        accessibilityRole="header"
        nativeID={titleId}
        ref={titleRef}
      >
        {title}
      </UiText>
      <UiText nativeID={consequenceId}>{consequence}</UiText>
      {children}
      <View style={styles.actions}>
        <Button
          testID="dialog-cancel"
          label={cancelLabel}
          variant="secondary"
          onPress={onCancel}
          disabled={busy}
        />
        <Button
          label={confirmLabel}
          variant={destructive ? 'destructive' : 'primary'}
          onPress={onConfirm}
          busy={busy}
          busyLabel={busyLabel}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing[3], padding: spacing[4] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] },
});
