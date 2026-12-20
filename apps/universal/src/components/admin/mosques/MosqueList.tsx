import { useEffect, useState } from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';
import {
  Button,
  Card,
  DataTable,
  Feedback,
  Input,
  Pagination,
  RecordList,
  UiText,
  Select,
  useUi,
} from '@mamoor/ui/components';
import {
  mosqueStatuses,
  type MosqueClient,
  type MosqueFilters,
  type MosqueSummary,
} from '../../../lib/admin/mosques';
import { AdminSection } from '../AdminShell';
import { mosqueCopy } from './copy';
import { MosqueBadge, MosqueFailure, mosqueStyles } from './parts';

type ListQuery = {
  filters: MosqueFilters;
  cursors: (string | null)[];
  page: number;
};
export const firstMosquePage: ListQuery = {
  filters: {},
  cursors: [null],
  page: 1,
};

export function MosqueList({
  client,
  query,
  onQuery,
  onBack,
  onCreate,
  onOpen,
}: {
  client: MosqueClient;
  query: ListQuery;
  onQuery: (query: ListQuery) => void;
  onBack: () => void;
  onCreate: () => void;
  onOpen: (id: string) => void;
}) {
  const { locale } = useUi();
  const copy = mosqueCopy(locale);
  const { width } = useWindowDimensions();
  const [filter, setFilter] = useState(query.filters);
  const [attempt, setAttempt] = useState(0);
  const [receipt, setReceipt] = useState<{
    query: ListQuery;
    attempt: number;
    result: Awaited<ReturnType<MosqueClient['list']>>;
  } | null>(null);
  const result =
    receipt?.query === query && receipt.attempt === attempt
      ? receipt.result
      : null;
  const page = query.page;
  const cursor = query.cursors[page - 1] ?? null;

  useEffect(() => {
    let current = true;
    void client.list(query.filters, cursor).then((result) => {
      if (current) setReceipt({ query, attempt, result });
    });
    return () => {
      current = false;
    };
  }, [client, cursor, query, attempt]);

  function search() {
    const { search, country, city, status } = filter;
    const filters: MosqueFilters = {};
    if (search?.trim()) filters.search = search.trim();
    if (country?.trim()) filters.country = country.trim();
    if (city?.trim()) filters.city = city.trim();
    if (status) filters.status = status;
    onQuery({ ...firstMosquePage, filters });
  }

  function clear() {
    setFilter({});
    onQuery({ ...firstMosquePage });
  }

  function paginate(next: number) {
    if (result?.kind !== 'ok') return;
    const cursor = result.data.nextCursor;
    if (next === page + 1 && cursor) {
      onQuery({
        ...query,
        page: next,
        cursors: [...query.cursors.slice(0, page), cursor],
      });
    } else if (next === page - 1 && next > 0) {
      onQuery({ ...query, page: next });
    }
  }

  const openButton = (row: MosqueSummary) => (
    <Button
      testID={'mosque-open-' + row.mosqueId}
      label={copy.open + ' — ' + row.name}
      variant="secondary"
      onPress={() => onOpen(row.mosqueId)}
    />
  );
  const location = (row: MosqueSummary) => row.city + ' · ' + row.country;
  const columns = [
    { key: 'name', label: copy.name, render: (row: MosqueSummary) => row.name },
    {
      key: 'location',
      label: copy.city + ' / ' + copy.country,
      render: location,
    },
    {
      key: 'status',
      label: copy.status,
      render: (row: MosqueSummary) => <MosqueBadge status={row.status} />,
    },
    {
      key: 'actions',
      label: copy.actions,
      render: openButton,
    },
  ];

  return (
    <AdminSection
      title={copy.mosques}
      actions={
        <View style={mosqueStyles.row}>
          <Button label={copy.back} variant="secondary" onPress={onBack} />
          <Button
            testID="mosque-create"
            label={copy.create}
            onPress={onCreate}
          />
        </View>
      }
    >
      <Card>
        <Input
          testID="mosques-search-name"
          label={copy.searchName}
          value={filter.search ?? ''}
          maxLength={120}
          onChangeText={(search) => setFilter({ ...filter, search })}
          onSubmitEditing={search}
          returnKeyType="search"
        />
        <Input
          label={copy.country}
          maxLength={100}
          value={filter.country ?? ''}
          onChangeText={(country) => setFilter({ ...filter, country })}
          onSubmitEditing={search}
        />
        <Input
          label={copy.city}
          maxLength={100}
          value={filter.city ?? ''}
          onChangeText={(city) => setFilter({ ...filter, city })}
          onSubmitEditing={search}
        />
        <Select
          label={copy.status}
          placeholder={copy.allStatuses}
          value={filter.status ?? ''}
          options={[
            { value: '', label: copy.allStatuses },
            ...mosqueStatuses.map((value) => ({ value, label: copy[value] })),
          ]}
          onChange={(value) =>
            setFilter({
              ...filter,
              status: mosqueStatuses.find((status) => status === value),
            })
          }
        />
        <View style={mosqueStyles.row}>
          <Button label={copy.search} onPress={search} />
          <Button label={copy.clear} onPress={clear} variant="secondary" />
        </View>
      </Card>
      {!result ? (
        <Feedback state="loading" message={copy.loading} />
      ) : result.kind === 'error' ? (
        <MosqueFailure
          retryLabel={copy.retry}
          code={result.code}
          onRetry={() => setAttempt((value) => value + 1)}
        />
      ) : (
        <>
          {result.data.items.length ? (
            Platform.OS === 'web' && width < 768 ? (
              <RecordList label={copy.mosques}>
                {result.data.items.map((row) => (
                  <View key={row.mosqueId} role="listitem">
                    <Card title={row.name}>
                      <UiText>{location(row)}</UiText>
                      <MosqueBadge status={row.status} />
                      {openButton(row)}
                    </Card>
                  </View>
                ))}
              </RecordList>
            ) : (
              <DataTable
                label={copy.mosques}
                rows={result.data.items}
                rowKey={(row) => row.mosqueId}
                columns={columns}
              />
            )
          ) : (
            <Feedback state="empty" message={copy.empty} />
          )}
          {page > 1 || result.data.nextCursor ? (
            <Pagination
              page={page}
              totalPages={page + Number(Boolean(result.data.nextCursor))}
              pageLabel={
                copy.page + ' ' + new Intl.NumberFormat(locale).format(page)
              }
              previousLabel={copy.previous}
              nextLabel={copy.next}
              onPageChange={paginate}
            />
          ) : null}
        </>
      )}
    </AdminSection>
  );
}
