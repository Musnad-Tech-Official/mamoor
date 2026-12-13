import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import {
  Button,
  Card,
  Dialog,
  Feedback,
  Input,
  Select,
  UiText,
  useUi,
} from '@mamoor/ui/components';
import type { AdminFailure } from '../../../lib/admin/contracts';
import {
  isInviteEmail,
  isMosqueTimeZone,
  lifecycleChoices,
  newMosqueRequestId,
  type MosqueClient,
  type MosqueDetail,
  type MosqueFields,
  type MosqueMutation,
  type MosqueStatus,
} from '../../../lib/admin/mosques';
import { mosqueCopy } from './copy';
import { MosqueFailure, mosqueStyles } from './parts';

export type MosqueAction =
  | { kind: 'create' | 'edit' | 'settings' | 'invite' | 'assign' }
  | { kind: 'transition'; target: MosqueStatus };

type Copy = ReturnType<typeof mosqueCopy>;
type Draft = MosqueFields & {
  email: string;
  reason: string;
  subjectId: string;
};
const limits = {
  name: 120,
  country: 100,
  city: 100,
  timeZone: 100,
  email: 254,
  reason: 400,
  subjectId: 36,
};
type Field = keyof Draft;
type Attempt = { mutation: MosqueMutation; requestId: string };
const metadataFields = ['name', 'country', 'city', 'timeZone'] as const;

export function actionTitle(
  copy: Copy,
  action: MosqueAction,
  record?: MosqueDetail,
) {
  switch (action.kind) {
    case 'transition':
      if (action.target === 'archived') return copy.archive;
      if (action.target === 'suspended') return copy.suspend;
      if (record?.status === 'archived') return copy.restore;
      return record?.status === 'suspended' ? copy.reactivate : copy.activate;
    default:
      return copy[action.kind];
  }
}

function consequence(copy: Copy, action: MosqueAction, record?: MosqueDetail) {
  if (action.kind === 'invite') return copy.inviteConfirm;
  if (action.kind === 'assign') return copy.assignConfirm;
  if (action.kind !== 'transition') return '';
  if (action.target === 'archived') return copy.archiveConfirm;
  if (action.target === 'suspended') return copy.suspendConfirm;
  return record?.status === 'archived'
    ? copy.restoreConfirm
    : copy.activateConfirm;
}

function candidate(record?: MosqueDetail) {
  const invitation = record?.invitation;
  return invitation?.subjectId
    ? [{ label: invitation.email, value: invitation.subjectId }]
    : [];
}

function allowed(action: MosqueAction, record?: MosqueDetail) {
  if (action.kind === 'create') return true;
  if (!record) return false;
  if (action.kind === 'transition')
    return (
      lifecycleChoices(record.status).includes(action.target) &&
      (action.target !== 'active' || record.hasActiveAdmin)
    );
  if (action.kind === 'invite' || action.kind === 'assign') {
    if (record.status !== 'pending' || record.hasActiveAdmin) return false;
    if (action.kind === 'assign') return candidate(record).length > 0;
    return !record.invitation || record.invitation.status === 'expired';
  }
  return record.status !== 'archived';
}

export function MosqueForm({
  client,
  action,
  record,
  onCancel,
  onSaved,
  reload,
}: {
  client: MosqueClient;
  action: MosqueAction;
  record?: MosqueDetail;
  onCancel: () => void;
  onSaved: (record: MosqueDetail, action: MosqueAction) => void;
  reload?: () => Promise<AdminFailure | null>;
}) {
  const { locale } = useUi();
  const copy = mosqueCopy(locale);
  const title = actionTitle(copy, action, record);
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const [errors, setErrors] = useState<Partial<Draft>>({});
  const [failure, setFailure] = useState<AdminFailure | null>(null);
  const [reloadFailure, setReloadFailure] = useState<AdminFailure | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<MosqueMutation | null>(null);
  const [uncertain, setUncertain] = useState<Attempt | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const possible = allowed(action, record);
  const editing = !busy && !uncertain;
  const mustReload = failure === 'conflict' && reload !== undefined;
  const fields: readonly Field[] = {
    create: metadataFields,
    edit: metadataFields,
    settings: ['timeZone'],
    invite: ['email', 'reason'],
    assign: ['subjectId', 'reason'],
    transition: ['reason'],
  }[action.kind] as readonly Field[];

  function value(key: Field) {
    if (key === 'email' || key === 'reason' || key === 'subjectId') {
      return edits[key] ?? '';
    }
    return edits[key] ?? record?.[key] ?? '';
  }

  function change(key: Field, next: string) {
    setEdits((previous) => ({ ...previous, [key]: next }));
    setErrors((previous) => ({ ...previous, [key]: undefined }));
    if (failure === 'invalid') setFailure(null);
  }

  async function send(mutation: MosqueMutation, prior?: Attempt) {
    if (running.current) return;
    let attempt: Attempt;
    try {
      attempt = prior ?? { mutation, requestId: newMosqueRequestId() };
    } catch {
      setFailure('unavailable');
      setReview(null);
      return;
    }
    running.current = true;
    setBusy(true);
    setFailure(null);
    setReloadFailure(null);
    setReloaded(false);
    const result = await client.mutate(attempt.mutation, attempt.requestId);
    running.current = false;
    if (!mounted.current) return;
    setReview(null);
    setBusy(false);
    if (result.kind === 'ok') {
      onSaved(result.data, action);
      return;
    }
    setFailure(result.code);
    setUncertain(
      result.code === 'unconfirmed' || result.code === 'unavailable'
        ? attempt
        : null,
    );
  }

  async function refreshDraft() {
    if (!reload || running.current) return;
    running.current = true;
    setBusy(true);
    setReloadFailure(null);
    const code = await reload();
    running.current = false;
    if (!mounted.current) return;
    setBusy(false);
    setReloadFailure(code);
    if (code === null) {
      setFailure(null);
      setReloaded(true);
    }
  }

  function submit() {
    if (running.current || !possible || uncertain || mustReload) return;
    const nextErrors: Partial<Draft> = {};
    for (const key of fields) {
      const input = value(key).trim();
      if (!input) nextErrors[key] = copy.required;
      else if (Array.from(input).length > limits[key])
        nextErrors[key] = copy.long;
      else if (key === 'timeZone' && !isMosqueTimeZone(input))
        nextErrors[key] = copy.zoneError;
      else if (key === 'email' && !isInviteEmail(input))
        nextErrors[key] = copy.emailError;
      else if (key === 'subjectId' && input !== record?.invitation?.subjectId)
        nextErrors[key] = copy.required;
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;

    const metadata = {
      name: value('name').trim(),
      country: value('country').trim(),
      city: value('city').trim(),
      timeZone: value('timeZone').trim(),
    };
    if (action.kind === 'create') {
      void send({
        operation: 'mosque.create',
        data: { ...metadata, expectedRevision: 0 },
      });
      return;
    }
    if (!record) return;
    const revision = {
      mosqueId: record.mosqueId,
      expectedRevision: record.revision,
    };
    const reason = value('reason').trim();
    switch (action.kind) {
      case 'edit': {
        const changes: Partial<MosqueFields> = {};
        for (const key of metadataFields)
          if (metadata[key] !== record[key]) changes[key] = metadata[key];
        if (!Object.keys(changes).length) {
          setErrors({ name: copy.unchanged });
          return;
        }
        void send({
          operation: 'mosque.edit',
          data: { ...revision, ...changes },
        });
        break;
      }
      case 'settings':
        if (metadata.timeZone === record.timeZone) {
          setErrors({ timeZone: copy.unchanged });
          return;
        }
        void send({
          operation: 'mosque.updateSettings',
          data: { ...revision, timeZone: metadata.timeZone },
        });
        break;
      case 'invite':
        setReview({
          operation: 'mosque.inviteFirstAdmin',
          data: {
            ...revision,
            email: value('email').trim().toLowerCase(),
            reason,
          },
        });
        break;
      case 'assign':
        setReview({
          operation: 'mosque.assignAdmin',
          data: { ...revision, subjectId: value('subjectId'), reason },
        });
        break;
      case 'transition':
        setReview({
          operation: 'mosque.transition',
          data: { ...revision, status: action.target, reason },
        });
        break;
    }
  }

  const confirm =
    action.kind === 'invite' ||
    action.kind === 'assign' ||
    action.kind === 'transition';
  const label = {
    name: copy.name,
    country: copy.country,
    city: copy.city,
    timeZone: copy.timeZone,
    email: copy.inviteEmail,
    reason: copy.inviteReason,
  };
  return (
    <Card title={title}>
      {fields.map((key) =>
        key === 'subjectId' ? (
          <Select
            key={key}
            testID="mosque-form-subjectId"
            label={copy.candidate}
            placeholder={copy.chooseCandidate}
            value={value(key)}
            options={candidate(record)}
            error={errors[key]}
            disabled={!editing}
            onChange={(next) => change(key, next)}
          />
        ) : (
          <Input
            key={key}
            testID={'mosque-form-' + key}
            label={label[key]}
            hint={key === 'timeZone' ? copy.zoneHint : undefined}
            error={errors[key]}
            value={value(key)}
            editable={editing}
            maxLength={limits[key] * 2}
            entryDirection={
              key === 'email' || key === 'timeZone' ? 'ltr' : undefined
            }
            autoCapitalize={
              key === 'email' || key === 'timeZone' ? 'none' : undefined
            }
            autoCorrect={key !== 'email' && key !== 'timeZone'}
            keyboardType={key === 'email' ? 'email-address' : undefined}
            multiline={key === 'reason'}
            onChangeText={(next) => change(key, next)}
          />
        ),
      )}
      {reloaded ? <Feedback state="success" message={copy.reloaded} /> : null}
      {failure === 'conflict' ? (
        <Feedback
          state="conflict"
          message={mustReload ? copy.conflict : copy.createConflict}
        >
          {reload ? (
            <Button
              testID="mosque-form-reload"
              label={copy.reload}
              onPress={() => void refreshDraft()}
              busy={busy}
              variant="secondary"
            />
          ) : null}
        </Feedback>
      ) : uncertain ? (
        <Feedback state="unconfirmed" message={copy.uncertain}>
          <Button
            testID="mosque-form-retry"
            label={copy.retryRequest}
            onPress={() => void send(uncertain.mutation, uncertain)}
            busy={busy}
            busyLabel={copy.saving}
          />
        </Feedback>
      ) : failure ? (
        <MosqueFailure code={failure} />
      ) : null}
      {reloadFailure ? <MosqueFailure code={reloadFailure} /> : null}
      {!possible ? (
        <Feedback state="unauthorized" message={copy.blockedDraft} />
      ) : null}
      <View style={mosqueStyles.row}>
        <Button
          label={copy.cancel}
          variant="secondary"
          onPress={onCancel}
          disabled={!editing}
        />
        <Button
          testID="mosque-form-submit"
          label={
            confirm
              ? copy.review
              : action.kind === 'create'
                ? copy.create
                : copy.save
          }
          onPress={submit}
          busy={!review && busy}
          busyLabel={copy.saving}
          disabled={!editing || !possible || mustReload}
        />
      </View>
      <Dialog
        visible={Boolean(review)}
        title={title}
        consequence={consequence(copy, action, record)}
        cancelLabel={copy.cancel}
        confirmLabel={copy.confirm}
        onCancel={() => setReview(null)}
        onConfirm={() => {
          if (review) void send(review);
        }}
        busy={busy}
        busyLabel={copy.saving}
        destructive={action.kind === 'transition' && action.target !== 'active'}
      >
        {record ? <UiText>{record.name}</UiText> : null}
        {action.kind === 'invite' ? (
          <UiText>{value('email').trim().toLowerCase()}</UiText>
        ) : null}
        {action.kind === 'assign' ? (
          <UiText>{record?.invitation?.email}</UiText>
        ) : null}
        {confirm ? <UiText>{value('reason').trim()}</UiText> : null}
      </Dialog>
    </Card>
  );
}
