import type { AdminFailure, AdminTransport } from './contracts';
import { isContextId, type AuthorizationContext } from '../auth/authorization';

export const mosqueStatuses = [
  'pending',
  'active',
  'suspended',
  'archived',
] as const;
export type MosqueStatus = (typeof mosqueStatuses)[number];

type Result<T> =
  { kind: 'ok'; data: T } | { kind: 'error'; code: AdminFailure };

export type MosqueFields = {
  name: string;
  country: string;
  city: string;
  timeZone: string;
};

export type MosqueSummary = MosqueFields & {
  mosqueId: string;
  status: MosqueStatus;
  revision: number;
  hasActiveAdmin: boolean;
};

const inviteStatuses = [
  'pending',
  'delivered',
  'activated',
  'eligible',
  'expired',
] as const;
export type Invitation = {
  email: string;
  status: (typeof inviteStatuses)[number];
  subjectId?: string;
};
type HistoryEvent = {
  from: MosqueStatus | null;
  to: MosqueStatus;
  at: string;
  reason: string | null;
  revision: number;
};

export type MosqueDetail = MosqueSummary & {
  invitation: Invitation | null;
  history: HistoryEvent[];
};

export type MosqueFilters = {
  search?: string;
  country?: string;
  city?: string;
  status?: MosqueStatus;
};
type MosquePage = { items: MosqueSummary[]; nextCursor: string | null };

type Revision = { mosqueId: string; expectedRevision: number };
export type MosqueMutation =
  | { operation: 'mosque.create'; data: MosqueFields & { expectedRevision: 0 } }
  | { operation: 'mosque.edit'; data: Revision & Partial<MosqueFields> }
  | {
      operation: 'mosque.updateSettings';
      data: Revision & Pick<MosqueFields, 'timeZone'>;
    }
  | {
      operation: 'mosque.inviteFirstAdmin';
      data: Revision & { email: string; reason: string };
    }
  | {
      operation: 'mosque.assignAdmin';
      data: Revision & { subjectId: string; reason: string };
    }
  | {
      operation: 'mosque.transition';
      data: Revision & { status: MosqueStatus; reason: string };
    };

function object(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function isChoice<T extends string>(
  choices: readonly T[],
  value: unknown,
): value is T {
  return choices.some((choice) => choice === value);
}
function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readSummary(value: unknown): MosqueSummary | null {
  const record = object(value);
  if (!record) return null;
  const {
    mosqueId,
    name,
    country,
    city,
    timeZone,
    status,
    revision,
    hasActiveAdmin,
  } = record;
  if (
    !isContextId(mosqueId) ||
    typeof name !== 'string' ||
    !name ||
    typeof country !== 'string' ||
    !country ||
    typeof city !== 'string' ||
    !city ||
    typeof timeZone !== 'string' ||
    !timeZone ||
    !isChoice(mosqueStatuses, status) ||
    !isRevision(revision) ||
    typeof hasActiveAdmin !== 'boolean'
  )
    return null;
  return {
    mosqueId,
    name,
    country,
    city,
    timeZone,
    status,
    revision,
    hasActiveAdmin,
  };
}

function readInvitation(value: unknown): Invitation | null {
  const invite = object(value);
  if (!invite) return null;
  const { email, status, subjectId } = invite;
  if (!isInviteEmail(email) || !isChoice(inviteStatuses, status)) return null;
  if (status === 'eligible' || status === 'activated')
    return isContextId(subjectId) ? { email, status, subjectId } : null;
  return { email, status };
}

function readDetail(value: unknown, platform: boolean): MosqueDetail | null {
  const summary = readSummary(value);
  const record = object(value);
  if (
    !summary ||
    !record ||
    !Array.isArray(record.history) ||
    record.history.length > 50
  )
    return null;
  const history: HistoryEvent[] = [];
  for (const item of record.history as unknown[]) {
    const row = object(item);
    if (!row) return null;
    const { from, to, at, reason, revision } = row;
    if (
      (from !== null && !isChoice(mosqueStatuses, from)) ||
      !isChoice(mosqueStatuses, to) ||
      typeof at !== 'string' ||
      !Number.isFinite(Date.parse(at)) ||
      (reason !== null && typeof reason !== 'string') ||
      !isRevision(revision)
    )
      return null;
    history.push({ from, to, at, reason, revision });
  }
  const invitation =
    platform && record.invitation !== null
      ? readInvitation(record.invitation)
      : null;
  if (platform && record.invitation !== null && !invitation) return null;
  return { ...summary, history, invitation };
}

export const mosquePageSize = 15;

function invalid(): Result<never> {
  return { kind: 'error', code: 'unconfirmed' };
}

export function createMosqueClient(
  context: AuthorizationContext,
  transport: AdminTransport,
) {
  const platform = context.role === 'super_admin';
  const scoped = context.role === 'mosque_admin';
  const allowedTarget = (id: string) =>
    platform || (scoped && context.mosqueId === id);
  const denied = { kind: 'error', code: 'forbidden' } as const;

  async function send(
    operation: string,
    data: Record<string, unknown>,
    mutation = false,
  ) {
    try {
      return await transport({
        version: 1,
        operation,
        contextId: context.id,
        data,
      });
    } catch {
      return {
        kind: 'error',
        code: mutation ? 'unconfirmed' : 'unavailable',
      } as const;
    }
  }

  return {
    async list(
      filters: MosqueFilters,
      cursor: string | null,
    ): Promise<Result<MosquePage>> {
      if (!platform) return denied;
      const reply = await send('mosque.list', {
        ...filters,
        ...(cursor ? { cursor } : {}),
        limit: mosquePageSize,
      });
      if (reply.kind === 'error') return reply;
      const page = object(reply.data);
      if (
        !page ||
        !Array.isArray(page.items) ||
        page.items.length > mosquePageSize
      )
        return invalid();
      const { nextCursor } = page;
      if (
        nextCursor !== null &&
        (!isContextId(nextCursor) || nextCursor === cursor)
      )
        return invalid();
      const items: MosqueSummary[] = [];
      const ids = new Set<string>();
      for (const item of page.items as unknown[]) {
        const mosque = readSummary(item);
        if (!mosque || ids.has(mosque.mosqueId)) return invalid();
        ids.add(mosque.mosqueId);
        items.push(mosque);
      }
      if (nextCursor !== null && nextCursor !== items.at(-1)?.mosqueId)
        return invalid();
      return { kind: 'ok', data: { items, nextCursor } };
    },

    async get(id: string, settings = false): Promise<Result<MosqueDetail>> {
      if (!allowedTarget(id)) return denied;
      const reply = await send(settings ? 'mosque.settings' : 'mosque.get', {
        mosqueId: id,
      });
      if (reply.kind === 'error') return reply;
      const detail = readDetail(reply.data, platform);
      return detail?.mosqueId === id.toLowerCase()
        ? { kind: 'ok', data: detail }
        : invalid();
    },

    async mutate(
      mutation: MosqueMutation,
      requestId: string,
    ): Promise<Result<MosqueDetail>> {
      const { operation, data } = mutation;
      const target = 'mosqueId' in data ? data.mosqueId : null;
      if (
        !platform &&
        (!target ||
          !allowedTarget(target) ||
          (operation !== 'mosque.edit' &&
            operation !== 'mosque.updateSettings'))
      )
        return denied;
      const reply = await send(operation, { ...data, requestId }, true);
      if (reply.kind === 'error') return reply;
      const detail = readDetail(reply.data, platform);
      if (
        !detail ||
        object(reply.data)?.requestId !== requestId.toLowerCase() ||
        (target !== null && detail.mosqueId !== target.toLowerCase())
      )
        return invalid();
      return { kind: 'ok', data: detail };
    },
  };
}

export type MosqueClient = ReturnType<typeof createMosqueClient>;

export function newMosqueRequestId(): string {
  // Expo SDK 57 installs a native UUID v4 function on Android and iOS.
  const id = globalThis.crypto?.randomUUID?.() ?? globalThis.expo?.uuidv4?.();
  if (!isContextId(id)) throw new Error('UUID unavailable');
  return id.toLowerCase();
}

export function isInviteEmail(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)
  );
}

export function isMosqueTimeZone(value: string) {
  if (
    !value ||
    value.length > 100 ||
    /^(?:posix\/|right\/|localtime$|posixrules$)/i.test(value)
  )
    return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    // The database performs the definitive check of its IANA time zone names.
    return /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(value);
  } catch {
    return false;
  }
}

export function lifecycleChoices(status: MosqueStatus): MosqueStatus[] {
  switch (status) {
    case 'archived':
      return ['active'];
    case 'active':
      return ['suspended', 'archived'];
    case 'pending':
    case 'suspended':
      return ['active', 'archived'];
  }
}
