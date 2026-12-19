import { useRef } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  type Text,
} from 'react-native';
import { useUi } from './context';
import { DialogContent, type DialogProps } from './dialog-content';

export function Dialog({ visible, busy, onCancel, ...props }: DialogProps) {
  const { colors } = useUi();
  const notice = useRef<Text>(null);
  const dismiss = () => {
    if (!busy) onCancel();
  };

  return (
    <Modal
      visible={visible}
      presentationStyle="fullScreen"
      onRequestClose={dismiss}
      onShow={() => {
        if (notice.current)
          AccessibilityInfo.sendAccessibilityEvent(notice.current, 'focus');
      }}
    >
      <KeyboardAvoidingView
        accessibilityViewIsModal
        onAccessibilityEscape={dismiss}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.layout, { backgroundColor: colors.surface }]}
      >
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
        >
          <DialogContent
            {...props}
            busy={busy}
            onCancel={onCancel}
            titleRef={notice}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  layout: { flex: 1 },
});
