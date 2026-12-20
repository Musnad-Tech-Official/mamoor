// Presentation responses for the disposable native UI probe. No service calls.
import type {
  AdminFailure,
  AdminResult,
  AdminTransport,
} from '../src/lib/admin/contracts';
import type { AuthorizationContext } from '../src/lib/auth/authorization';

const mosqueId = '11111111-1111-4111-8111-111111111009';
const subjectId = '11111111-1111-4111-8111-111111111010';
export const fixturePlatform: AuthorizationContext = {
  id: '11111111-1111-4111-8111-111111111011',
  role: 'super_admin',
  mosqueId: null,
  halaqaId: null,
};
export const fixtureScoped: AuthorizationContext = {
  id: '11111111-1111-4111-8111-111111111012',
  role: 'mosque_admin',
  mosqueId,
  halaqaId: null,
};

type RecordStatus = 'pending' | 'active' | 'suspended';
type HistoryEvent = {
  from: RecordStatus | null;
  to: RecordStatus;
  at: string;
  reason: string | null;
  revision: number;
};
type FixtureMosque = {
  mosqueId: string;
  revision: number;
  hasActiveAdmin: boolean;
  name: string;
  country: string;
  city: string;
  timeZone: string;
  status: RecordStatus;
  history: HistoryEvent[];
  invitation: {
    email: string;
    status: 'delivered' | 'activated';
    subjectId?: string;
  } | null;
};

function received(data: unknown): AdminResult {
  return { kind: 'ok', data };
}
function rejected(code: AdminFailure): AdminResult {
  return { kind: 'error', code };
}

export function createNativeAdminFixture() {
  let mosque: FixtureMosque | null = null;
  let deliveredRead = false;

  const transport: AdminTransport = async ({
    version,
    operation,
    contextId,
    data,
  }) => {
    if (version !== 1) return rejected('invalid');
    const platform = contextId === fixturePlatform.id;
    const local = contextId === fixtureScoped.id && mosque?.status === 'active';
    if (!platform && !local) return rejected('forbidden');
    if (operation === 'mosque.list') {
      return platform
        ? received({ items: mosque ? [mosque] : [], nextCursor: null })
        : rejected('forbidden');
    }

    const requestId = data.requestId;
    if (operation === 'mosque.create' && platform) {
      const { name, country, city, timeZone } = data;
      if (
        typeof requestId !== 'string' ||
        data.expectedRevision !== 0 ||
        name !== 'Device Test Mosque' ||
        country !== 'SA' ||
        city !== 'Riyadh' ||
        timeZone !== 'Asia/Riyadh'
      )
        return rejected('invalid');
      if (mosque) return rejected('conflict');
      mosque = {
        mosqueId,
        revision: 1,
        hasActiveAdmin: false,
        name,
        country,
        city,
        timeZone,
        status: 'pending',
        invitation: null,
        history: [
          {
            from: null,
            to: 'pending',
            at: '2026-12-01T00:00:00.000Z',
            reason: null,
            revision: 1,
          },
        ],
      };
      return received({ ...mosque, requestId });
    }

    if (!mosque || data.mosqueId !== mosqueId) return rejected('missing');
    if (operation === 'mosque.get' || operation === 'mosque.settings') {
      if (
        platform &&
        operation === 'mosque.get' &&
        mosque.invitation?.status === 'delivered'
      ) {
        // The first read is the automatic post-write refresh. The next is the
        // operator's explicit refresh after simulated out-of-band activation.
        if (deliveredRead) {
          mosque = {
            ...mosque,
            invitation: {
              ...mosque.invitation,
              status: 'activated',
              subjectId,
            },
          };
        }
        deliveredRead = true;
      }
      return received(platform ? mosque : { ...mosque, invitation: null });
    }

    if (typeof requestId !== 'string') return rejected('invalid');
    if (data.expectedRevision !== mosque.revision) return rejected('conflict');
    switch (operation) {
      case 'mosque.updateSettings':
        if (data.timeZone !== (local ? 'Asia/Aden' : 'Asia/Dubai'))
          return rejected('invalid');
        mosque = {
          ...mosque,
          timeZone: local ? 'Asia/Aden' : 'Asia/Dubai',
          revision: mosque.revision + 1,
        };
        break;
      case 'mosque.inviteFirstAdmin':
        if (
          !platform ||
          mosque.invitation ||
          data.email !== 'first-admin@example.test' ||
          data.reason !== 'Device invitation'
        )
          return rejected('invalid');
        mosque = {
          ...mosque,
          revision: mosque.revision + 1,
          invitation: { email: data.email, status: 'delivered' },
        };
        break;
      case 'mosque.assignAdmin':
        if (
          !platform ||
          mosque.invitation?.subjectId !== subjectId ||
          data.subjectId !== subjectId ||
          data.reason !== 'Device assignment'
        )
          return rejected('invalid');
        mosque = {
          ...mosque,
          revision: mosque.revision + 1,
          hasActiveAdmin: true,
        };
        break;
      case 'mosque.transition': {
        const from = mosque.status;
        const to = from === 'active' ? 'suspended' : 'active';
        const reasons = {
          pending: 'Device activation',
          active: 'Device suspension',
          suspended: 'Device reactivation',
        };
        if (
          !platform ||
          !mosque.hasActiveAdmin ||
          data.status !== to ||
          data.reason !== reasons[from] ||
          (from !== 'pending' && mosque.timeZone !== 'Asia/Aden')
        )
          return rejected('invalid');
        mosque = {
          ...mosque,
          revision: mosque.revision + 1,
          status: to,
          history: [
            ...mosque.history,
            {
              from,
              to,
              at: new Date(
                Date.UTC(2026, 11, 1, 0, mosque.revision),
              ).toISOString(),
              reason: data.reason,
              revision: mosque.revision + 1,
            },
          ],
        };
        break;
      }
      default:
        return rejected('forbidden');
    }
    return received({
      ...mosque,
      requestId,
      invitation: platform ? mosque.invitation : null,
    });
  };

  return { transport, canSwitchToScoped: () => mosque?.status === 'active' };
}
