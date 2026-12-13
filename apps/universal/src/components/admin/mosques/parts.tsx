import { spacing } from '@mamoor/ui';
import {
  Badge,
  Button,
  Feedback,
  type FeedbackState,
  useUi,
} from '@mamoor/ui/components';
import { StyleSheet } from 'react-native';
import type { AdminFailure } from '../../../lib/admin/contracts';
import type { MosqueStatus } from '../../../lib/admin/mosques';
import { mosqueCopy } from './copy';

const statusIntent = {
  pending: 'warning',
  active: 'success',
  suspended: 'danger',
  archived: 'neutral',
} as const;

export function MosqueBadge({ status }: { status: MosqueStatus }) {
  const { locale } = useUi();
  return (
    <Badge label={mosqueCopy(locale)[status]} intent={statusIntent[status]} />
  );
}

export function MosqueFailure({
  code,
  onRetry,
  committed,
  retryLabel,
}: {
  code: AdminFailure;
  onRetry?: () => void;
  committed?: boolean;
  retryLabel?: string;
}) {
  const { locale } = useUi();
  const copy = mosqueCopy(locale);
  const messages = {
    invalid: ['invalid', copy.invalid],
    unauthorized: ['unauthorized', copy.denied],
    forbidden: ['unauthorized', copy.denied],
    missing: ['failed', copy.missing],
    conflict: ['conflict', copy.conflict],
    unavailable: ['failed', copy.failed],
    unconfirmed: ['unconfirmed', copy.readUnconfirmed],
  } satisfies Record<AdminFailure, [FeedbackState, string]>;
  const [state, message] = messages[code];
  return (
    <Feedback state={state} message={committed ? copy.refreshFailed : message}>
      {onRetry && (
        <Button
          label={retryLabel ?? copy.reload}
          onPress={onRetry}
          variant="secondary"
        />
      )}
    </Feedback>
  );
}

export const mosqueStyles = StyleSheet.create({
  stack: { gap: spacing[2], minWidth: 0 },
  row: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing[1],
  },
});
