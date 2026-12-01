// What the gateway still lacks for the product to work — the gateway answers, a data exporter sends
// its events to the ingester, the ingester takes them —, said to the installation administrators at the
// top of the home and of the gateway until it is finished, with where to finish it. It goes away by
// itself once nothing blocks; what is only advised is said with the rest, never alone.
import React from 'react';
import { Link } from '../shared/router.jsx';
import { Callout, Icon, useLoad } from '../shared/ui.jsx';
import { api, useSession } from './context.jsx';
import { tr } from '../shared/i18n.jsx';

// what is missing, in the language of the reader
const SAID = {
  gateway_unreachable: (m) => tr('the gateway does not answer{0}: nothing is projected, nothing is checked', [m.error ? ` (${m.error})` : '']),
  exporter: () => tr('no data exporter sends the events of the gateway to the ingester: no dashboard, no consumption of the plans, no usage billed'),
  exporter_disabled: () => tr('the data exporter of the product is disabled on the gateway: its events are not sent'),
  events_refused: () => tr('the gateway pushes its events with another token than the one of the ingester: they are lost'),
  product_key: (m) => tr('the product calls the gateway with {0}, a key it did not make: the setup makes its own, with only the rights it needs', [m.client_id || tr('no key')]),
};
const said = (m) => (SAID[m.code] ? SAID[m.code](m) : m.message);

const WHERE = {
  setup: () => [tr('Open the setup'), '/gateway/setup'],
  connection: () => [tr('Check the connection'), '/gateway/connection'],
  ingestion: () => [tr('See the pushes of the gateway'), '/gateway/ingestion'],
};

export function GatewayReadiness({ on }) {
  const { user } = useSession();
  const state = useLoad(() => (user?.is_admin ? api.get('/gateway/readiness').catch(() => null) : Promise.resolve(null)), [user?.is_admin]);
  const r = state.data;
  if (!r || r.ready) return null;
  const blocking = r.missing.filter((m) => m.level === 'blocking');
  const advised = r.missing.filter((m) => m.level !== 'blocking');
  const [label, to] = (WHERE[blocking[0]?.where] || WHERE.setup)();
  return (
    <div className="mb-16">
    <Callout kind="warning" title={tr('Finish connecting the gateway')}>
      <div className="col gap-6">
        <span>{r.setup_ran_at ? tr('What the product needs of the gateway is not all there yet:') : tr('The setup of the gateway has not run yet, and what the product needs of it is not all there:')}</span>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {blocking.map((m) => (
            <li key={m.code}>{said(m)}</li>
          ))}
          {advised.map((m) => (
            <li key={m.code} className="muted">
              {tr('advised:')} {said(m)}
            </li>
          ))}
        </ul>
        {on !== to && (
          <Link to={to} className="btn sm" style={{ alignSelf: 'flex-start' }}>
            <Icon name="settings" /> {label}
          </Link>
        )}
      </div>
    </Callout>
    </div>
  );
}
