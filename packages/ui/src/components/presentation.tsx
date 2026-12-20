import { useEffect, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { radii, spacing } from '../tokens/scale';
import { Button } from './controls';
import { UiText, useUi, webDirection } from './context';

export function Card({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  const { colors, direction } = useUi();
  return (
    <View
      {...webDirection(direction)}
      role={title ? 'region' : undefined}
      accessibilityLabel={title}
      style={[
        styles.card,
        {
          direction,
          backgroundColor: colors.surface,
          borderColor: colors.border,
        },
      ]}
    >
      {title ? (
        <UiText kind="heading3" accessibilityRole="header">
          {title}
        </UiText>
      ) : null}
      {children}
    </View>
  );
}

export type BadgeIntent = 'neutral' | 'success' | 'danger' | 'warning' | 'info';

export function Badge({
  label,
  intent = 'neutral',
}: {
  label: string;
  intent?: BadgeIntent;
}) {
  const { colors } = useUi();
  const accent = {
    neutral: colors.unmarked,
    success: colors.present,
    danger: colors.absent,
    warning: colors.late,
    info: colors.excused,
  }[intent];
  return (
    <View style={[styles.badge, { backgroundColor: accent }]}>
      <UiText
        kind="secondary"
        tone={intent === 'neutral' ? 'onUnmarked' : 'onAttendance'}
      >
        {label}
      </UiText>
    </View>
  );
}

export type FeedbackState =
  | 'loading'
  | 'saving'
  | 'empty'
  | 'offline'
  | 'unconfirmed'
  | 'unauthorized'
  | 'invalid'
  | 'failed'
  | 'conflict'
  | 'partial'
  | 'success';

export function Feedback({
  state,
  title,
  message,
  children,
}: {
  state: FeedbackState;
  title?: string;
  message: string;
  children?: ReactNode;
}) {
  useEffect(() => {
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(
        [title, message].filter(Boolean).join('. '),
      );
    }
  }, [title, message, state]);

  const urgent =
    state === 'failed' ||
    state === 'unauthorized' ||
    state === 'conflict' ||
    state === 'invalid';
  const { colors, direction } = useUi();
  const accent = {
    loading: colors.focus,
    saving: colors.focus,
    empty: colors.border,
    offline: colors.late,
    unconfirmed: colors.late,
    unauthorized: colors.absent,
    invalid: colors.absent,
    failed: colors.absent,
    conflict: colors.late,
    partial: colors.late,
    success: colors.present,
  }[state];
  return (
    <View
      {...webDirection(direction)}
      style={[
        styles.feedback,
        {
          direction,
          borderStartColor: accent,
          backgroundColor: colors.surface,
        },
      ]}
    >
      <View
        style={styles.content}
        role={urgent ? 'alert' : 'status'}
        accessibilityLiveRegion={urgent ? 'assertive' : 'polite'}
        aria-atomic
      >
        {title ? <UiText kind="heading3">{title}</UiText> : null}
        <UiText>{message}</UiText>
      </View>
      {children}
    </View>
  );
}

export type RecordAction = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
};

function RowActions({ actions }: { actions?: readonly RecordAction[] }) {
  return (
    <View style={styles.actions}>
      {actions?.map(({ label, onPress, disabled, destructive }) => (
        <Button
          key={label}
          label={label}
          onPress={onPress}
          disabled={disabled}
          variant={destructive ? 'destructive' : 'secondary'}
        />
      ))}
    </View>
  );
}

export function ListRow({
  title,
  details,
  status,
  actions,
}: {
  title: string;
  details?: string;
  status?: { label: string; intent?: BadgeIntent };
  actions?: readonly RecordAction[];
}) {
  const { colors, direction } = useUi();
  return (
    <View
      role="listitem"
      {...webDirection(direction)}
      style={[styles.listRow, { direction, borderColor: colors.border }]}
    >
      <UiText kind="heading3" accessibilityRole="header">
        {title}
      </UiText>
      {details ? <UiText tone="secondaryText">{details}</UiText> : null}
      {status ? <Badge {...status} /> : null}
      {actions?.length ? <RowActions actions={actions} /> : null}
    </View>
  );
}

export function RecordList({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const { direction } = useUi();
  return (
    <View
      {...webDirection(direction)}
      accessibilityLabel={label}
      role="list"
      style={[styles.content, { direction }]}
    >
      {children}
    </View>
  );
}

export type TableColumn<Row> = {
  key: string;
  label: string;
  render: (row: Row) => ReactNode;
};

export function DataTable<Row>({
  label,
  rows,
  rowKey,
  columns,
}: {
  label: string;
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  columns: readonly TableColumn<Row>[];
}) {
  const { colors, direction } = useUi();
  const { fontScale, width } = useWindowDimensions();
  const stacked =
    Platform.OS !== 'web' ||
    width / fontScale < Math.max(768, columns.length * 145);

  const renderCell = (column: TableColumn<Row>, row: Row) => {
    const content = column.render(row);
    return typeof content === 'number' || typeof content === 'string' ? (
      <UiText>{content}</UiText>
    ) : (
      content
    );
  };

  if (stacked) {
    return (
      <RecordList label={label}>
        {rows.map((row) => (
          <View
            role="listitem"
            key={rowKey(row)}
            style={[styles.listRow, { borderColor: colors.border }]}
          >
            {columns.map((column) => (
              <View key={column.key} style={styles.content}>
                <UiText kind="secondary" tone="secondaryText">
                  {column.label}
                </UiText>
                {renderCell(column, row)}
              </View>
            ))}
          </View>
        ))}
      </RecordList>
    );
  }

  return (
    <View
      role="table"
      accessibilityLabel={label}
      {...webDirection(direction)}
      style={[styles.table, { direction, borderColor: colors.border }]}
    >
      <View
        role="row"
        style={[styles.tableRow, { backgroundColor: colors.background }]}
      >
        {columns.map((column) => (
          <View role="columnheader" key={column.key} style={styles.cell}>
            <UiText kind="heading3">{column.label}</UiText>
          </View>
        ))}
      </View>
      {rows.map((row) => (
        <View
          role="row"
          key={rowKey(row)}
          style={[
            styles.tableRow,
            { borderTopColor: colors.border, borderTopWidth: 1 },
          ]}
        >
          {columns.map((column) => (
            <View role="cell" key={column.key} style={styles.cell}>
              {renderCell(column, row)}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

export function Pagination({
  page,
  totalPages,
  pageLabel,
  previousLabel,
  nextLabel,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  pageLabel: string;
  previousLabel: string;
  nextLabel: string;
  onPageChange: (page: number) => void;
}) {
  const { direction } = useUi();
  return (
    <View
      {...webDirection(direction)}
      role="navigation"
      style={[styles.actions, { direction }]}
    >
      <Button
        label={previousLabel}
        onPress={() => onPageChange(page - 1)}
        variant="secondary"
        disabled={page <= 1}
      />
      <UiText role="status" accessibilityLiveRegion="polite">
        {pageLabel}
      </UiText>
      <Button
        label={nextLabel}
        onPress={() => onPageChange(page + 1)}
        variant="secondary"
        disabled={page >= totalPages}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radii[2],
    borderWidth: 1,
    gap: spacing[2],
    padding: spacing[3],
  },
  badge: {
    alignSelf: 'flex-start',
    borderRadius: radii[1],
    paddingHorizontal: spacing[1],
    paddingVertical: spacing[0],
  },
  content: { gap: spacing[1] },
  feedback: {
    borderRadius: radii[1],
    borderStartWidth: 4,
    gap: spacing[2],
    padding: spacing[3],
  },
  listRow: {
    borderWidth: 1,
    borderRadius: radii[1],
    gap: spacing[1],
    padding: spacing[2],
  },
  actions: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing[1],
  },
  table: { borderWidth: 1, borderRadius: radii[1] },
  tableRow: { flexDirection: 'row' },
  cell: { flex: 1, minWidth: 0, padding: spacing[2] },
});
