import { useMemo, useState } from 'react';
import { Button, Card, Feedback, useUi } from '@mamoor/ui/components';
import type { AdminTransport } from '../../../lib/admin/contracts';
import { createMosqueClient } from '../../../lib/admin/mosques';
import type { AuthorizationContext } from '../../../lib/auth/authorization';
import { AdminSection } from '../AdminShell';
import { mosqueCopy } from './copy';
import { MosqueDetail } from './MosqueDetail';
import { MosqueForm } from './MosqueForm';
import { firstMosquePage, MosqueList } from './MosqueList';

type Props = {
  context: AuthorizationContext;
  transport: AdminTransport;
  onContextsChanged?: () => void;
};

type Screen =
  | { view: 'landing' | 'list' | 'create' }
  | { view: 'detail'; mosqueId: string; created: boolean };

export function MosqueAdministration(props: Props) {
  const { id, role, mosqueId } = props.context;
  return (
    <AdministrationForContext key={[id, role, mosqueId].join('/')} {...props} />
  );
}

function AdministrationForContext({
  context,
  transport,
  onContextsChanged,
}: Props) {
  const { locale } = useUi();
  const copy = mosqueCopy(locale);
  const { id, role, mosqueId, halaqaId } = context;
  const client = useMemo(
    () => createMosqueClient({ id, role, mosqueId, halaqaId }, transport),
    [id, role, mosqueId, halaqaId, transport],
  );
  const [screen, setScreen] = useState<Screen>({ view: 'landing' });
  const [query, setQuery] = useState(firstMosquePage);
  const list = () => setScreen({ view: 'list' });

  if (context.role === 'mosque_admin' && context.mosqueId)
    return (
      <MosqueDetail
        key={context.mosqueId}
        client={client}
        mosqueId={context.mosqueId}
        platform={false}
        created={false}
      />
    );

  if (context.role !== 'super_admin')
    return <Feedback state="unauthorized" message={copy.denied} />;

  switch (screen.view) {
    case 'landing':
      return (
        <AdminSection title={copy.platform}>
          <Card>
            <Feedback state="success" message={copy.platformReady} />
            <Button
              testID="mosques-open"
              label={copy.openMosques}
              onPress={list}
            />
          </Card>
        </AdminSection>
      );
    case 'list':
      return (
        <MosqueList
          client={client}
          query={query}
          onQuery={setQuery}
          onBack={() => setScreen({ view: 'landing' })}
          onCreate={() => setScreen({ view: 'create' })}
          onOpen={(mosqueId) =>
            setScreen({ view: 'detail', mosqueId, created: false })
          }
        />
      );
    case 'create':
      return (
        <MosqueForm
          client={client}
          action={{ kind: 'create' }}
          onCancel={list}
          onSaved={({ mosqueId }) =>
            setScreen({ view: 'detail', mosqueId, created: true })
          }
        />
      );
    case 'detail':
      return (
        <MosqueDetail
          key={screen.mosqueId}
          client={client}
          mosqueId={screen.mosqueId}
          platform
          created={screen.created}
          onBack={list}
          onContextsChanged={onContextsChanged}
        />
      );
  }
}
