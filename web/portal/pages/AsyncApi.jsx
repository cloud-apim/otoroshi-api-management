// The reference of an event-driven api: its AsyncAPI specification rendered by Scalar, as an OpenAPI is —
// its channels, their operations, their messages and their schemas, searchable. Scalar sends nothing for
// an AsyncAPI: the channels of an event broker proxy are tried in its own tab.
import React, { Suspense, lazy } from 'react';
import { Callout, Empty, Loader, Loading, useLoad } from '../../shared/ui.jsx';
import { Link } from '../../shared/router.jsx';
import { api } from '../context.jsx';
import { useI18n } from '../i18n.jsx';

const ApiReference = lazy(() => import('./ApiReference.jsx'));

export function AsyncReference({ a }) {
  const { t } = useI18n();
  const state = useLoad(() => api.get(`/apis/${a.id}/asyncapi`), [a.id]);
  if (state.error?.status === 404)
    return (
      <div className="card">
        <Empty title={t('asyncapi.none')} icon="doc" />
      </div>
    );
  return (
    <div className="col gap-16">
      <Callout kind="info">
        {t('asyncapi.serversHint')}
        {a.type === 'events' && (
          <>
            {' '}
            <Link to={`/apis/${a.id}/try`} className="link">
              {t('asyncapi.try')}
            </Link>
          </>
        )}
      </Callout>
      <Loader state={state}>
        {(spec) => (
          <Suspense fallback={<Loading />}>
            <ApiReference spec={spec} />
          </Suspense>
        )}
      </Loader>
    </div>
  );
}
