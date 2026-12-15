// Subscribing from the console: a producer or an administrator grants a subscription — for an
// application of their own, of a user of the console or of a user of the portal (made for them when they
// have none) —, the validation of the plan skipped or not, its payment waived or the consumer's: their
// choice. The terms are not asked, the grant stands for them; the team of the application is told.
// (POST …/applications { for_user }, POST …/subscriptions { grant })
import React, { useState } from 'react';
import { Callout, Field, Input, Modal, Seg, Select, Switch, TextArea, errorMessage, useLoad, useToast } from '../../shared/ui.jsx';
import { MetadataForm } from '../../shared/metadata.jsx';
import { tr } from '../../shared/i18n.jsx';
import { useWs } from '../context.jsx';

const NEW = '__new';

export function GrantDialog({ apiId: fixedApi = null, planId: fixedPlan = null, application: fixedApp = null, user: fixedUser = null, onClose, onDone }) {
  const { wapi, slug, session } = useWs();
  const toast = useToast();
  const me = session.user;
  const [apiId, setApiId] = useState(fixedApi || '');
  const [planId, setPlanId] = useState(fixedPlan || '');
  // for whom: oneself, a user of the console, a user of the portal
  const [who, setWho] = useState(fixedUser ? fixedUser.side : 'me');
  const [userId, setUserId] = useState(fixedUser?.id || '');
  const [appId, setAppId] = useState(fixedApp?.id || '');
  const [newApp, setNewApp] = useState({ name: '', team_id: '' });
  const [skipValidation, setSkipValidation] = useState(true);
  const [payment, setPayment] = useState('offered');
  const [note, setNote] = useState('');
  const [metadata, setMetadata] = useState({});
  const [busy, setBusy] = useState(false);

  const side = who === 'portal' ? 'portal' : 'console';
  const target = who === 'me' ? me?.id : userId;
  const apis = useLoad(() => (fixedApi ? Promise.resolve([]) : wapi.get('/apis')), [slug, fixedApi]);
  const plans = useLoad(() => (apiId ? wapi.get(`/apis/${apiId}/plans`) : Promise.resolve(null)), [slug, apiId]);
  const published = (plans.data?.plans || []).filter((p) => p.status === 'published');
  const plan = published.find((p) => p.id === planId) || null;
  const fields = useLoad(() => (apiId && planId ? wapi.get(`/apis/${apiId}/plans/${planId}/subscription-fields`) : Promise.resolve([])), [slug, apiId, planId]);
  // the values written in hard are the plan's: nobody gives them
  const asked = (fields.data || []).filter((f) => f.value === undefined || f.value === null);
  const members = useLoad(() => (!fixedApp && !fixedUser && who !== 'me' ? wapi.get(`/members?side=${side}`) : Promise.resolve([])), [slug, who, fixedApp, fixedUser]);
  const apps = useLoad(() => (!fixedApp && target ? wapi.get(`/applications?user=${target}&side=${side}`) : Promise.resolve([])), [slug, target, side, fixedApp]);
  // the teams of the console of the person an application is made for (a user of the portal has their own)
  const teams = useLoad(() => (!fixedApp && target && side === 'console' ? wapi.get(`/teams?user=${target}&side=console`) : Promise.resolve([])), [slug, target, side, fixedApp]);
  const making = !fixedApp && (appId === NEW || (apps.data && !apps.data.length && target));
  const paid = plan?.pricing?.kind === 'paid';
  const manual = plan?.validation === 'manual';

  // the required fields of its request form, filled
  const filled = asked.every((f) => !f.required || (metadata[f.key] !== undefined && metadata[f.key] !== null && metadata[f.key] !== ''));
  const ready = apiId && plan && filled && (fixedApp || (target && (making ? newApp.name.trim() && (side === 'portal' || newApp.team_id) : appId)));
  const submit = async () => {
    setBusy(true);
    try {
      let application = fixedApp?.id || appId;
      if (making) {
        const body = { name: newApp.name.trim(), ...(side === 'console' ? { team_id: newApp.team_id } : {}), ...(who === 'me' ? {} : { for_user: target }) };
        application = (await wapi.post('/applications', body)).id;
      }
      const sub = await wapi.post('/subscriptions', {
        api_id: apiId,
        plan_id: planId,
        application_id: application,
        metadata,
        grant: { skip_validation: skipValidation, payment, note },
      });
      toast(
        sub.status === 'active'
          ? tr('Subscription granted: active')
          : sub.status === 'pending_payment'
            ? tr('Subscription granted: the consumer pays it from the portal')
            : tr('Subscription granted: to review')
      );
      onDone?.(sub);
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={tr('Subscribe an application')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button className="btn primary" disabled={!ready || busy} onClick={submit}>
            {tr('Grant the subscription')}
          </button>
        </>
      }
    >
      <p className="muted small">{tr('Granted by you: for one of your applications, or on behalf of a user of the console or of the portal. They are told; the application, its key and its subscription are theirs.')}</p>
      {!fixedApi && (
        <Field label={tr('API')}>
          <Select
            value={apiId}
            onChange={(v) => {
              setApiId(v);
              setPlanId('');
            }}
            options={[{ value: '', label: tr('choose…') }, ...(apis.data || []).map((a) => ({ value: a.id, label: `${a.name} ${a.version}` }))]}
          />
        </Field>
      )}
      {apiId && (
        <Field label={tr('Plan')} error={plans.data && !plans.data.snapshot ? tr('this API is not deployed: there is nothing to subscribe to') : null}>
          <Select
            value={planId}
            onChange={setPlanId}
            options={[
              { value: '', label: tr('choose…') },
              ...published.map((p) => ({
                value: p.id,
                label: [p.name, p.validation === 'manual' ? tr('manual validation') : null, p.pricing?.kind === 'paid' ? tr('paid') : null, p.subscribable === false ? tr('not self-service') : null].filter(Boolean).join(' · '),
              })),
            ]}
          />
        </Field>
      )}
      {!fixedApp && (
        <>
          {!fixedUser && (
            <Field label={tr('For')}>
              <Seg
                value={who}
                onChange={(v) => {
                  setWho(v);
                  setUserId('');
                  setAppId('');
                }}
                options={[
                  { value: 'me', label: tr('Me') },
                  { value: 'console', label: tr('A user of the console') },
                  { value: 'portal', label: tr('A user of the portal') },
                ]}
              />
            </Field>
          )}
          {who !== 'me' && !fixedUser && (
            <Field label={who === 'portal' ? tr('User of the portal') : tr('User of the console')}>
              <Select
                value={userId}
                onChange={(v) => {
                  setUserId(v);
                  setAppId('');
                }}
                options={[{ value: '', label: tr('choose…') }, ...(members.data || []).filter((m) => m.id !== me?.id).map((m) => ({ value: m.id, label: m.name ? `${m.name} — ${m.email}` : m.email }))]}
              />
            </Field>
          )}
          {target && (
            <Field label={tr('Application')}>
              <Select
                value={making ? NEW : appId}
                onChange={setAppId}
                options={[
                  ...(apps.data?.length ? [{ value: '', label: tr('choose…') }] : []),
                  ...(apps.data || []).map((a) => ({ value: a.id, label: `${a.name} — ${a.team_name}` })),
                  { value: NEW, label: tr('A new application…') },
                ]}
              />
            </Field>
          )}
          {making && (
            <div className="grid-2">
              <Field label={tr('Name of the application')}>
                <Input value={newApp.name} onChange={(v) => setNewApp({ ...newApp, name: v })} />
              </Field>
              {side === 'console' ? (
                <Field label={tr('Its team')} hint={who === 'me' ? null : tr('a team of theirs')}>
                  <Select value={newApp.team_id} onChange={(v) => setNewApp({ ...newApp, team_id: v })} options={[{ value: '', label: tr('choose…') }, ...(teams.data || []).map((t) => ({ value: t.id, label: t.name }))]} />
                </Field>
              ) : (
                <div className="hint" style={{ alignSelf: 'end' }}>
                  {tr('made in their own team on the portal')}
                </div>
              )}
            </div>
          )}
        </>
      )}
      {plan && (
        <>
          {manual && (
            <Switch checked={skipValidation} onChange={setSkipValidation} label={skipValidation ? tr('Validation skipped: active at once') : tr('To review, like a request')} />
          )}
          {paid && (
            <Field label={tr('Payment')}>
              <Seg
                value={payment}
                onChange={setPayment}
                options={[
                  { value: 'offered', label: tr('Offered') },
                  { value: 'consumer', label: tr('Paid by the consumer') },
                ]}
              />
              <div className="hint">{payment === 'offered' ? tr('no payment: active without one') : tr('waiting for its payment, made from the portal')}</div>
            </Field>
          )}
          {plan.terms?.enabled && <Callout kind="info">{tr('The terms of use of this plan are not asked: you grant it.')}</Callout>}
          {asked.length > 0 && (
            <Field label={tr('Its request form')}>
              <MetadataForm fields={asked} values={metadata} onChange={setMetadata} />
            </Field>
          )}
          <Field label={tr('A word to them')} hint={tr('in the notification they receive')}>
            <TextArea value={note} onChange={setNote} rows={2} />
          </Field>
        </>
      )}
    </Modal>
  );
}
