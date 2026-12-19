import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import {
  Button,
  Card,
  Feedback,
  ListRow,
  RecordList,
  UiText,
  useUi,
} from '@mamoor/ui/components';
import type { AdminFailure } from '../../../lib/admin/contracts';
import {
  lifecycleChoices,
  type MosqueClient,
  type MosqueDetail as MosqueRecord,
} from '../../../lib/admin/mosques';
import { AdminSection } from '../AdminShell';
import { mosqueCopy } from './copy';
import { actionTitle, MosqueForm, type MosqueAction } from './MosqueForm';
import { MosqueBadge, MosqueFailure, mosqueStyles } from './parts';

type ReadResult = Awaited<ReturnType<MosqueClient['get']>>;
type Notice =
  | 'saved'
  | 'inviteSubmitted'
  | 'assignmentSaved'
  | 'transitionSaved'
  | 'created';

export function MosqueDetail({
  client,
  mosqueId,
  platform,
  created,
  onBack,
  onContextsChanged,
}: {
  client: MosqueClient;
  mosqueId: string;
  platform: boolean;
  created: boolean;
  onBack?: () => void;
  onContextsChanged?: () => void;
}) {
  const { locale } = useUi();
  const copy = mosqueCopy(locale);
  const [read, setRead] = useState<ReadResult | null>(null);
  const [notice, setNotice] = useState<Notice | null>(
    created ? 'created' : null,
  );
  const [action, setAction] = useState<MosqueAction | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const loading = useRef(false);

  useEffect(() => {
    let current = true;
    void client.get(mosqueId).then((result) => {
      if (current) setRead(result);
    });
    return () => {
      current = false;
      generation.current += 1;
      loading.current = false;
    };
  }, [client, mosqueId]);

  const record = read?.kind === 'ok' ? read.data : null;

  async function reload(
    settings = false,
    preserveOnFailure = false,
  ): Promise<AdminFailure | null> {
    if (loading.current) return 'unavailable';
    loading.current = true;
    const request = ++generation.current;
    setBusy(true);
    const result = await client.get(mosqueId, settings);
    if (generation.current !== request) return 'unavailable';

    loading.current = false;
    setBusy(false);
    if (
      result.kind === 'ok' ||
      !preserveOnFailure ||
      result.code === 'unauthorized' ||
      result.code === 'forbidden' ||
      result.code === 'missing'
    )
      setRead(result);
    return result.kind === 'error' ? result.code : null;
  }

  async function settings() {
    const failure = await reload(true);
    if (!failure) {
      setNotice(null);
      setAction({ kind: 'settings' });
    }
  }

  function saved(result: MosqueRecord, currentAction: MosqueAction) {
    setAction(null);
    setRead({ kind: 'ok', data: result });
    const kind = currentAction.kind;
    setNotice(
      kind === 'invite'
        ? 'inviteSubmitted'
        : kind === 'assign'
          ? 'assignmentSaved'
          : kind === 'transition'
            ? 'transitionSaved'
            : 'saved',
    );
    // The mutation receipt may be a replay. Refresh before exposing new actions.
    void reload(kind === 'settings');
    if (kind === 'assign' || kind === 'transition') onContextsChanged?.();
  }

  const pendingOnboarding =
    record?.status === 'pending' && !record.hasActiveAdmin;
  const invite = record?.invitation;
  const inviteStatus =
    invite &&
    {
      pending: copy.invitePending,
      delivered: copy.inviteDelivered,
      activated: copy.inviteActivated,
      eligible: copy.inviteEligible,
      expired: copy.inviteExpired,
    }[invite.status];

  function openAction(next: MosqueAction) {
    setNotice(null);
    setAction(next);
  }

  return (
    <AdminSection
      title={record?.name ?? copy.details}
      actions={
        record ? (
          <View style={mosqueStyles.row}>
            <UiText tone="secondaryText">
              {platform ? copy.platformScope : copy.mosqueScope}
            </UiText>
            <MosqueBadge status={record.status} />
          </View>
        ) : undefined
      }
    >
      {onBack && !action ? (
        <Button
          label={copy.back}
          variant="secondary"
          onPress={onBack}
          disabled={busy}
        />
      ) : null}
      {!read ? <Feedback state="loading" message={copy.loading} /> : null}
      {read?.kind === 'error' ? (
        <MosqueFailure
          code={read.code}
          committed={
            Boolean(notice) &&
            (read.code === 'unavailable' || read.code === 'unconfirmed')
          }
          onRetry={() => void reload(action?.kind === 'settings')}
        />
      ) : null}
      {record && notice ? (
        <Feedback state="success" message={copy[notice]} />
      ) : null}
      {busy && !action ? (
        <Feedback state="loading" message={copy.loading} />
      ) : null}

      {record && action ? (
        <MosqueForm
          client={client}
          action={action}
          record={record}
          onCancel={() => setAction(null)}
          onSaved={saved}
          reload={() => reload(action.kind === 'settings', true)}
        />
      ) : (
        record && (
          <>
            <Card title={copy.details}>
              <UiText>
                {record.city} · {record.country}
              </UiText>
              <UiText tone="secondaryText">
                {copy.timeZone} {record.timeZone}
              </UiText>
              {record.status !== 'archived' ? (
                <View style={mosqueStyles.row}>
                  <Button
                    testID="mosque-edit"
                    label={copy.edit}
                    variant="secondary"
                    disabled={busy}
                    onPress={() => openAction({ kind: 'edit' })}
                  />
                  <Button
                    testID="mosque-settings"
                    label={copy.settings}
                    variant="secondary"
                    disabled={busy}
                    onPress={() => void settings()}
                  />
                </View>
              ) : null}
            </Card>
            {platform && (record.status === 'pending' || invite) ? (
              <Card title={copy.firstAdmin}>
                {invite && <UiText>{invite.email}</UiText>}
                {inviteStatus ? (
                  <UiText role="status" accessibilityLiveRegion="polite">
                    {inviteStatus}
                  </UiText>
                ) : null}
                {record.hasActiveAdmin ? (
                  <UiText>{copy.assigned}</UiText>
                ) : (
                  !invite && <UiText>{copy.waiting}</UiText>
                )}
                {pendingOnboarding && (
                  <View style={mosqueStyles.row}>
                    {!invite || invite.status === 'expired' ? (
                      <Button
                        testID="mosque-invite"
                        label={copy.invite}
                        disabled={busy}
                        onPress={() => openAction({ kind: 'invite' })}
                      />
                    ) : null}
                    {invite?.subjectId ? (
                      <Button
                        testID="mosque-assign"
                        label={copy.assign}
                        disabled={busy}
                        onPress={() => openAction({ kind: 'assign' })}
                      />
                    ) : invite && invite.status !== 'expired' ? (
                      <Button
                        testID="mosque-refresh-invitation"
                        label={copy.refresh}
                        variant="secondary"
                        disabled={busy}
                        onPress={() => void reload()}
                      />
                    ) : null}
                  </View>
                )}
              </Card>
            ) : null}
            {platform ? (
              <Card title={copy.lifecycle}>
                {record.status !== 'active' ? (
                  <UiText>
                    {record.hasActiveAdmin
                      ? copy.assigned
                      : copy.activationBlocked}
                  </UiText>
                ) : null}
                {record.status === 'archived' ? (
                  <UiText>{copy.retention}</UiText>
                ) : null}
                <View style={mosqueStyles.row}>
                  {lifecycleChoices(record.status).map((target) => {
                    const action = { kind: 'transition', target } as const;
                    return (
                      <Button
                        key={target}
                        testID={'mosque-transition-' + target}
                        label={actionTitle(copy, action, record)}
                        variant={
                          target === 'archived' ? 'destructive' : 'secondary'
                        }
                        disabled={
                          busy ||
                          (target === 'active' && !record.hasActiveAdmin)
                        }
                        onPress={() => openAction(action)}
                      />
                    );
                  })}
                </View>
              </Card>
            ) : null}
            <Card title={copy.history}>
              {record.history.length ? (
                <RecordList label={copy.history}>
                  {record.history.map((event) => (
                    <ListRow
                      key={event.revision}
                      title={
                        event.from
                          ? copy[event.from] + ' → ' + copy[event.to]
                          : copy[event.to]
                      }
                      details={[
                        eventDate(event.at, locale, record.timeZone),
                        event.reason,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    />
                  ))}
                </RecordList>
              ) : (
                <UiText tone="secondaryText">{copy.noHistory}</UiText>
              )}
            </Card>
          </>
        )
      )}
    </AdminSection>
  );
}

function eventDate(value: string, locale: string, timeZone: string) {
  const options: Intl.DateTimeFormatOptions = {
    dateStyle: 'medium',
    timeStyle: 'short',
  };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(
      new Date(value),
    );
  } catch {
    return (
      new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(
        new Date(value),
      ) + ' UTC'
    );
  }
}
