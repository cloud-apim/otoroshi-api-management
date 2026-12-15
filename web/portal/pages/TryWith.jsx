// Trying an api with one of the consumer's own subscriptions: the subscription chosen (kept in the url),
// and a call through the gateway with its credential — its plan, its quotas — by the portal
// (POST /apis/<api>/test).
import React from 'react';
import { Link, useQuery } from '../../shared/router.jsx';
import { Icon, Select, useLoad } from '../../shared/ui.jsx';
import { api, usePortal } from '../context.jsx';
import { useI18n } from '../i18n.jsx';

export function useTryWith(a) {
  const { user } = usePortal();
  const [params, setParams] = useQuery();
  const chosen = params.get('with') || '';
  const subs = useLoad(() => (user ? api.get(`/apis/${a.id}/my-subscriptions`) : Promise.resolve([])), [a.id, user?.id]);
  return { user, chosen, choose: (v) => setParams({ with: v || null }), subs };
}

export function TryWith({ a, tab, state, help }) {
  const { t } = useI18n();
  const { user, chosen, choose, subs } = state;
  const list = subs.data || [];
  return (
    <div className="card pt-try-with">
      <div className="card-body row gap-12 wrap">
        <Icon name="key" />
        {!user ? (
          <span className="muted small grow">
            {t('ref.with.signIn')}{' '}
            <Link to={`/signin?next=${encodeURIComponent(`/apis/${a.id}/${tab}`)}`} className="link">
              {t('nav.signin')}
            </Link>
          </span>
        ) : subs.loading ? (
          <span className="spinner" />
        ) : !list.length ? (
          <span className="muted small grow">
            {t('ref.with.none')}{' '}
            <Link to={`/apis/${a.id}/plans`} className="link">
              {t('api.tab.plans')}
            </Link>
          </span>
        ) : (
          <>
            <label className="label" htmlFor={`try-with-${tab}`}>
              {t('ref.with')}
            </label>
            <Select
              id={`try-with-${tab}`}
              value={chosen}
              onChange={choose}
              options={[{ value: '', label: t('ref.with.nobody') }, ...list.map((s) => ({ value: s.id, label: `${s.application_name} — ${s.plan_name}` }))]}
              style={{ width: 'auto', minWidth: 260 }}
            />
            {help && <span className="muted small grow">{help}</span>}
          </>
        )}
      </div>
    </div>
  );
}

// the path of an endpoint of the api, from its base url
export const relativeTo = (a, url) => {
  const rel = String(url).slice(String(a.base_url).replace(/\/$/, '').length);
  return rel || '/';
};

// a call through the gateway with the chosen subscription
export const gatewayCall = (a, subscription, request) => api.post(`/apis/${a.id}/test`, { ...request, subscription_id: subscription || undefined });
