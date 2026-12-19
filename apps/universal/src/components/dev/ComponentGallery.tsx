import {
  Badge,
  Button,
  Card,
  DataTable,
  DateField,
  Dialog,
  Feedback,
  IconButton,
  Input,
  ListRow,
  Pagination,
  RecordList,
  Search,
  Select,
  TimeField,
  UiText,
  localDate,
  localDayRange,
  localTime,
  localTimeRange,
  type FeedbackState,
} from '@mamoor/ui/components';
import { spacing, type ThemePreference } from '@mamoor/ui';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocale } from '../../providers/LocaleProvider';
import { useTheme } from '../../providers/ThemeProvider';
import { AdminSection, AdminShell } from '../admin/AdminShell';

const words = {
  en: {
    title: 'Component gallery',
    preferences: 'Appearance and language',
    theme: 'Theme',
    themes: ['System', 'Light', 'Dark'],
    language: 'Language',
    controls: 'Form and button controls',
    name: 'Record name',
    hint: 'Use a name of at least two characters.',
    validation: 'Enter at least two characters.',
    add: 'Add record',
    clear: 'Clear name',
    icon: 'Clear name',
    busy: 'Saving record',
    toggle: 'Toggle saving example',
    records: 'Records',
    search: 'Search records',
    searchSubmit: 'Search',
    clearSearch: 'Clear search',
    results: (n: string) => 'Results: ' + n,
    filter: 'Status filter',
    all: 'All statuses',
    active: 'Active',
    pending: 'Pending',
    status: 'Status',
    actions: 'Actions',
    first: 'Sample Mosque A',
    second: 'Sample Mosque B',
    edit: (name: string) => 'Edit ' + name,
    previous: 'Previous page',
    next: 'Next page',
    page: (page: string, total: string) => 'Page ' + page + ' of ' + total,
    scheduling: 'Local schedule',
    startDate: 'Start date',
    endDate: 'End date',
    startTime: 'Start time',
    endTime: 'End time',
    dateFormat: 'Use YYYY-MM-DD.',
    timeFormat: 'Use HH:mm in 24-hour time.',
    dateError: 'Enter a valid calendar date.',
    timeError: 'Enter a valid local time.',
    dateRangeError: 'End date must be on or after start date.',
    timeRangeError: 'End time must be after start time on the same day.',
    feedback: 'Status and confirmation',
    feedbackLabel: 'Example status',
    feedbackStates: {
      loading: 'Loading records.',
      saving: 'Saving the record.',
      empty: 'No matching records.',
      offline: 'The connection was lost.',
      unconfirmed: 'The change is unconfirmed.',
      unauthorized: 'You do not have access to this record.',
      invalid: 'Correct the highlighted fields.',
      failed: 'The records could not be loaded.',
      conflict: 'This record changed. Reload before saving.',
      partial: 'Some changes were saved. Review the remaining records.',
      success: 'The change was confirmed.',
    },
    remove: 'Remove sample record',
    titleRemove: 'Remove Sample Mosque A?',
    consequence: 'The sample record will be removed from the gallery.',
    cancel: 'Cancel',
    confirm: 'Remove',
  },
  ar: {
    title: 'معرض المكوّنات',
    preferences: 'المظهر واللغة',
    theme: 'المظهر',
    themes: ['حسب النظام', 'فاتح', 'داكن'],
    language: 'اللغة',
    controls: 'حقول النموذج والأزرار',
    name: 'اسم السجل',
    hint: 'استخدم اسماً من حرفين على الأقل.',
    validation: 'أدخل حرفين على الأقل.',
    add: 'إضافة سجل',
    clear: 'مسح الاسم',
    icon: 'مسح الاسم',
    busy: 'جارٍ حفظ السجل',
    toggle: 'تبديل حالة الحفظ',
    records: 'السجلات',
    search: 'البحث في السجلات',
    searchSubmit: 'بحث',
    clearSearch: 'مسح البحث',
    results: (n: string) => 'النتائج: ' + n,
    filter: 'تصفية حسب الحالة',
    all: 'جميع الحالات',
    active: 'نشط',
    pending: 'قيد الانتظار',
    status: 'الحالة',
    actions: 'الإجراءات',
    first: 'المسجد التجريبي أ',
    second: 'المسجد التجريبي ب',
    edit: (name: string) => 'تعديل ' + name,
    previous: 'الصفحة السابقة',
    next: 'الصفحة التالية',
    page: (page: string, total: string) => 'الصفحة ' + page + ' من ' + total,
    scheduling: 'الجدول بالتوقيت المحلي',
    startDate: 'تاريخ البدء',
    endDate: 'تاريخ الانتهاء',
    startTime: 'وقت البدء',
    endTime: 'وقت الانتهاء',
    dateFormat: 'استخدم التنسيق YYYY-MM-DD.',
    timeFormat: 'استخدم التنسيق HH:mm بنظام ٢٤ ساعة.',
    dateError: 'أدخل تاريخاً صحيحاً.',
    timeError: 'أدخل وقتاً محلياً صحيحاً.',
    dateRangeError: 'يجب ألّا يسبق تاريخ الانتهاء تاريخ البدء.',
    timeRangeError: 'يجب أن يلي وقت الانتهاء وقت البدء في اليوم نفسه.',
    feedback: 'الحالة والتأكيد',
    feedbackLabel: 'حالة تجريبية',
    feedbackStates: {
      loading: 'جارٍ تحميل السجلات.',
      saving: 'جارٍ حفظ السجل.',
      empty: 'لا توجد سجلات مطابقة.',
      offline: 'انقطع الاتصال.',
      unconfirmed: 'لم يُؤكّد التغيير.',
      unauthorized: 'ليس لديك إذن للوصول إلى هذا السجل.',
      invalid: 'صحّح الحقول المحددة.',
      failed: 'تعذّر تحميل السجلات.',
      conflict: 'تغيّر هذا السجل. أعد تحميله قبل الحفظ.',
      partial: 'حُفظت بعض التغييرات. راجع السجلات المتبقية.',
      success: 'أُكّد التغيير.',
    },
    remove: 'إزالة السجل التجريبي',
    titleRemove: 'إزالة المسجد التجريبي أ؟',
    consequence: 'سيُزال السجل التجريبي من المعرض.',
    cancel: 'إلغاء',
    confirm: 'إزالة',
  },
} as const;

const states: readonly FeedbackState[] = [
  'loading',
  'saving',
  'empty',
  'offline',
  'unconfirmed',
  'unauthorized',
  'invalid',
  'failed',
  'conflict',
  'partial',
  'success',
];
const themeOptions = ['system', 'light', 'dark'] as const;
const formatZones = {
  en: 'Mosque time zone: Asia/Riyadh',
  ar: 'المنطقة الزمنية للمسجد: \u2066Asia/Riyadh\u2069',
};
type RecordExample = { id: string; name: string; status: 'active' | 'pending' };

export function ComponentGallery() {
  const { locale, setLocale } = useLocale();
  const { preference, setPreference } = useTheme();
  const copy = words[locale];
  const number = new Intl.NumberFormat(locale);
  const [name, setName] = useState('');
  const [validated, setValidated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [startDate, setStartDate] = useState('2026-12-12');
  const [endDate, setEndDate] = useState('2026-12-12');
  const [startTime, setStartTime] = useState('16:00');
  const [endTime, setEndTime] = useState('17:00');
  const [state, setState] = useState<FeedbackState>('empty');
  const [dialog, setDialog] = useState(false);
  const [removed, setRemoved] = useState(false);
  const records: RecordExample[] = [
    ...(removed
      ? []
      : [{ id: 'a', name: copy.first, status: 'active' as const }]),
    { id: 'b', name: copy.second, status: 'pending' },
  ];
  const filtered = records.filter(
    (record) =>
      (filter === 'all' || filter === record.status) &&
      record.name
        .toLocaleLowerCase(locale)
        .includes(query.trim().toLocaleLowerCase(locale)),
  );
  const totalPages = Math.max(1, filtered.length);
  const currentPage = Math.min(page, totalPages);
  const currentRecord = filtered[currentPage - 1];
  const actions = (record: RecordExample) => ({
    label: copy.edit(record.name),
    onPress: () => {
      setName(record.name);
      setValidated(false);
    },
  });
  const badge = (record: RecordExample) => ({
    label: copy[record.status],
    intent:
      record.status === 'active' ? ('success' as const) : ('warning' as const),
  });
  const zone = formatZones[locale];

  return (
    <AdminShell title={copy.title}>
      <AdminSection title={copy.preferences}>
        <Card>
          <Select
            label={copy.language}
            placeholder={copy.language}
            value={locale}
            onChange={(value) => setLocale(value === 'ar' ? 'ar' : 'en')}
            options={[
              { value: 'ar', label: 'العربية' },
              { value: 'en', label: 'English' },
            ]}
          />
          <Select
            label={copy.theme}
            placeholder={copy.theme}
            value={preference}
            onChange={(value) => setPreference(value as ThemePreference)}
            options={themeOptions.map((value, index) => ({
              value,
              label: copy.themes[index] ?? copy.theme,
            }))}
          />
        </Card>
      </AdminSection>
      <AdminSection title={copy.controls}>
        <Card>
          <Input
            label={copy.name}
            value={name}
            onChangeText={setName}
            hint={copy.hint}
            error={
              validated && name.trim().length < 2 ? copy.validation : undefined
            }
          />
          <View style={styles.actions}>
            <Button
              label={copy.add}
              busy={saving}
              busyLabel={copy.busy}
              onPress={() => {
                setValidated(true);
                if (name.trim().length >= 2) setState('success');
              }}
            />
            <Button
              label={copy.clear}
              variant="secondary"
              disabled={!name}
              onPress={() => setName('')}
            />
            <IconButton
              accessibilityLabel={copy.icon}
              variant="secondary"
              disabled={!name}
              icon={<UiText>×</UiText>}
              onPress={() => setName('')}
            />
            <Button
              label={copy.toggle}
              variant="secondary"
              accessibilityState={{ selected: saving }}
              onPress={() => setSaving(!saving)}
            />
          </View>
        </Card>
      </AdminSection>
      <AdminSection title={copy.records}>
        <Card>
          <Select
            label={copy.filter}
            placeholder={copy.filter}
            value={filter}
            onChange={(value) => {
              setFilter(value);
              setPage(1);
            }}
            options={[
              { value: 'all', label: copy.all },
              { value: 'active', label: copy.active },
              { value: 'pending', label: copy.pending },
            ]}
          />
          <Search
            label={copy.search}
            value={draft}
            onChangeText={setDraft}
            onSubmit={() => {
              setQuery(draft);
              setPage(1);
            }}
            onClear={() => {
              setDraft('');
              setQuery('');
              setPage(1);
            }}
            submitLabel={copy.searchSubmit}
            clearLabel={copy.clearSearch}
            resultsLabel={copy.results(number.format(filtered.length))}
          />
          <DataTable
            label={copy.records}
            rows={currentRecord ? [currentRecord] : []}
            rowKey={(row) => row.id}
            columns={[
              { key: 'name', label: copy.name, render: (row) => row.name },
              {
                key: 'status',
                label: copy.status,
                render: (row) => <Badge {...badge(row)} />,
              },
              {
                key: 'actions',
                label: copy.actions,
                render: (row) => (
                  <Button variant="secondary" {...actions(row)} />
                ),
              },
            ]}
          />
          <Pagination
            page={currentPage}
            totalPages={totalPages}
            pageLabel={copy.page(
              number.format(currentPage),
              number.format(totalPages),
            )}
            previousLabel={copy.previous}
            nextLabel={copy.next}
            onPageChange={setPage}
          />
          {currentRecord ? (
            <RecordList label={copy.records}>
              <ListRow
                title={currentRecord.name}
                status={badge(currentRecord)}
                actions={[actions(currentRecord)]}
              />
            </RecordList>
          ) : (
            <UiText role="status">{copy.feedbackStates.empty}</UiText>
          )}
        </Card>
      </AdminSection>
      <AdminSection title={copy.scheduling}>
        <Card>
          <DateField
            label={copy.startDate}
            value={startDate}
            onChangeText={setStartDate}
            zone={zone}
            hint={copy.dateFormat}
            invalidLabel={copy.dateError}
          />
          <DateField
            label={copy.endDate}
            value={endDate}
            onChangeText={setEndDate}
            zone={zone}
            hint={copy.dateFormat}
            invalidLabel={copy.dateError}
            error={
              localDate(startDate) &&
              localDate(endDate) &&
              !localDayRange(startDate, endDate)
                ? copy.dateRangeError
                : undefined
            }
          />
          <TimeField
            label={copy.startTime}
            value={startTime}
            onChangeText={setStartTime}
            zone={zone}
            hint={copy.timeFormat}
            invalidLabel={copy.timeError}
          />
          <TimeField
            label={copy.endTime}
            value={endTime}
            onChangeText={setEndTime}
            zone={zone}
            hint={copy.timeFormat}
            invalidLabel={copy.timeError}
            error={
              localTime(startTime) &&
              localTime(endTime) &&
              !localTimeRange(startTime, endTime)
                ? copy.timeRangeError
                : undefined
            }
          />
        </Card>
      </AdminSection>
      <AdminSection title={copy.feedback}>
        <Card>
          <Select
            label={copy.feedbackLabel}
            placeholder={copy.feedbackLabel}
            value={state}
            onChange={(value) => setState(value as FeedbackState)}
            options={states.map((value) => ({
              value,
              label: copy.feedbackStates[value],
            }))}
          />
          <Feedback state={state} message={copy.feedbackStates[state]} />
          <Button
            label={copy.remove}
            variant="destructive"
            disabled={removed}
            onPress={() => setDialog(true)}
          />
        </Card>
      </AdminSection>
      <Dialog
        visible={dialog}
        title={copy.titleRemove}
        consequence={copy.consequence}
        cancelLabel={copy.cancel}
        confirmLabel={copy.confirm}
        onCancel={() => setDialog(false)}
        onConfirm={() => {
          setRemoved(true);
          setState('success');
          setDialog(false);
        }}
        destructive
      />
    </AdminShell>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] },
});
