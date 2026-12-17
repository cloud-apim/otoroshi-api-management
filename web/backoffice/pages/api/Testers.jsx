// The testers of an API on the portal, set on the API: its test key — a key of the gateway its team gives, with
// the limits of its plan, which the testers of the portal send for whoever tries without a subscription — and the
// LLM the chat of an MCP server talks to. Applied at once — no snapshot, no deployment —, their secrets sealed in
// the product, never shown again.
//
// The test key is made here: a plan chosen, its request form filled, the product subscribes the application of
// the API kept for it and the testers reference that subscription. A key from elsewhere is given by hand.
import React, { useEffect, useState } from 'react';
import { Link } from '../../../shared/router.jsx';
import { Callout, Field, Input, Loader, Select, Setting, StatusBadge, errorMessage, useConfirm, useLoad, useToast } from '../../../shared/ui.jsx';
import { MetadataForm } from '../../../shared/metadata.jsx';
import { useWs } from '../../context.jsx';
import { tr } from '../../../shared/i18n.jsx';

const NO_KEY = { client_id: '', client_secret: '', audience: 'everyone' };
const NO_CHAT = { url: '', model: '', apiKey: '' };
const AUDIENCES = () => [
  { value: 'everyone', label: tr('For anyone who sees the API, visitors without an account too') },
  { value: 'signed_in', label: tr('For the people signed in to the portal') },
];

// a plan chosen, its request form filled: the product makes the key
function MakeKey({ api, audience, onMade, onCancel }) {
  const { wapi, slug } = useWs();
  const toast = useToast();
  const plans = useLoad(() => wapi.get(`/apis/${api.id}/plans`), [slug, api.id]);
  const published = (plans.data?.plans || []).filter((p) => p.status === 'published');
  const [planId, setPlanId] = useState('');
  const [metadata, setMetadata] = useState({});
  const [who, setWho] = useState(audience || 'everyone');
  const [busy, setBusy] = useState(false);
  const fields = useLoad(() => (planId ? wapi.get(`/apis/${api.id}/plans/${planId}/subscription-fields`) : Promise.resolve([])), [slug, api.id, planId]);
  // the values written in hard are the plan's: nobody gives them
  const asked = (fields.data || []).filter((f) => f.value === undefined || f.value === null);
  const filled = asked.every((f) => !f.required || (metadata[f.key] !== undefined && metadata[f.key] !== null && metadata[f.key] !== ''));
  const make = async () => {
    setBusy(true);
    try {
      onMade(await wapi.post(`/apis/${api.id}/testers/test-key`, { plan_id: planId, metadata, audience: who }));
      toast(tr('Test key made'));
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
    setBusy(false);
  };
  return (
    <div className="panel col gap-8">
      <Loader state={plans}>
        {() =>
          published.length ? (
            <>
              <Field label={tr('Its plan')} hint={tr('its limits are the ones of the key, shared by everyone who tries: a small plan out of self-service, made for it, is the right one')}>
                <Select
                  value={planId}
                  onChange={(v) => {
                    setPlanId(v);
                    setMetadata({});
                  }}
                  options={[{ value: '', label: tr('a published plan…') }, ...published.map((p) => ({ value: p.id, label: `${p.name}${p.subscribable ? '' : ` — ${tr('out of self-service')}`}` }))]}
                  aria-label={tr('plan of the test key')}
                />
              </Field>
              {planId && asked.length > 0 && <MetadataForm fields={asked} values={metadata} onChange={setMetadata} />}
              <Select value={who} onChange={setWho} options={AUDIENCES()} aria-label={tr('who tries with the test key')} />
              <div className="faint small">{tr('The product subscribes the application of this API kept for its test key — in the team of the API, made the first time —, its validation skipped, offered.')}</div>
              <div className="row gap-8">
                <button className="btn primary" disabled={busy || !planId || !filled} onClick={make}>
                  {tr('Make the test key')}
                </button>
                {onCancel && (
                  <button className="btn" onClick={onCancel}>
                    {tr('Cancel')}
                  </button>
                )}
              </div>
            </>
          ) : (
            <Callout kind="info">{tr('No published plan on the deployed version of this API: publish and deploy one first.')}</Callout>
          )
        }
      </Loader>
    </div>
  );
}

export function TestersTab({ api, readOnly }) {
  const { wapi, slug } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const state = useLoad(() => wapi.get(`/apis/${api.id}/testers`), [api.id]);
  const [chat, setChat] = useState(NO_CHAT);
  const [key, setKey] = useState(NO_KEY);
  const [making, setMaking] = useState(false);
  const [byHand, setByHand] = useState(false);
  const [busy, setBusy] = useState(false);
  const show = (t) => {
    setChat(t.chat || NO_CHAT);
    setKey(t.test_key?.subscription_id ? NO_KEY : t.test_key || NO_KEY);
    setByHand(!!t.test_key && !t.test_key.subscription_id);
    setMaking(false);
  };
  useEffect(() => {
    if (state.data) show(state.data);
  }, [state.data]);
  const put = async (body, said) => {
    setBusy(true);
    try {
      show(await wapi.put(`/apis/${api.id}/testers`, body));
      state.reload();
      toast(said);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
    setBusy(false);
  };
  const saveChat = () => put({ chat: chat.url ? chat : null }, tr('Testers saved'));
  const saveByHand = () => put({ test_key: key.client_id ? key : null }, tr('Testers saved'));
  return (
    <Loader state={state}>
      {(t) => {
        const made = t.test_key?.subscription_id ? t.test_key : null;
        return (
          <div className="card">
            <div className="card-head">
              <h3>{tr('Testers')}</h3>
            </div>
            <fieldset disabled={readOnly} className="ro-fieldset card-body">
              <p className="muted small">{tr('How the portal tries this API. It applies at once: no snapshot, no deployment. The secrets stay in the product.')}</p>
              <Setting
                label={tr('Test key')}
                help={tr('a key of the gateway for this API that the testers of the portal send for whoever tries it without a subscription: the reference, the composer, the chat. Never shown. Its limits are shared by everyone who tries: keep them small. None: the testers need a subscription')}
              >
                {made && !making ? (
                  <div className="col gap-8">
                    <div className="row gap-8 wrap">
                      <span>
                        {tr('The key of {0}, on plan {1}', [made.application_name || '—', made.plan_name || '—'])}
                      </span>
                      <StatusBadge status={made.status} />
                      {made.client_id && <span className="mono faint small">{made.client_id}</span>}
                    </div>
                    {made.status !== 'active' && <Callout kind="warning">{tr('Its subscription is not active: the testers offer no test key until it is.')}</Callout>}
                    <Select value={made.audience} onChange={(v) => put({ test_key: { audience: v } }, tr('Testers saved'))} options={AUDIENCES()} aria-label={tr('who tries with the test key')} />
                    {!readOnly && (
                      <div className="row gap-8 wrap">
                        <Link to={`/ws/${slug}/subscriptions?open=${made.subscription_id}`} className="btn sm">
                          {tr('Its subscription')}
                        </Link>
                        <button className="btn sm" onClick={() => setMaking(true)}>
                          {tr('Another plan')}
                        </button>
                        <button
                          className="btn sm danger"
                          disabled={busy}
                          onClick={async () =>
                            (await confirm({ title: tr('Remove the test key?'), message: tr('Its subscription is closed: the gateway revokes the key. The testers then need a subscription.'), confirmLabel: tr('Remove'), danger: true })) &&
                            put({ test_key: null }, tr('Test key removed'))
                          }
                        >
                          {tr('Remove')}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  !readOnly &&
                  (making || !byHand ? (
                    <div className="col gap-8">
                      <MakeKey api={api} audience={made?.audience} onMade={show} onCancel={made ? () => setMaking(false) : null} />
                      {!made && (
                        <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setByHand(true)}>
                          {tr('or give a key from elsewhere, by hand')}
                        </button>
                      )}
                      {made && <div className="faint small">{tr('Made, the new key replaces this one: its subscription is closed.')}</div>}
                    </div>
                  ) : (
                    <div className="col gap-8">
                      <div className="row">
                        <Input value={key.client_id} onChange={(v) => setKey({ ...key, client_id: v })} mono placeholder={tr('client id')} aria-label={tr('client id of the test key')} />
                        <Input value={key.client_secret} onChange={(v) => setKey({ ...key, client_secret: v })} mono type="password" placeholder={tr('client secret')} aria-label={tr('client secret of the test key')} />
                      </div>
                      <Select value={key.audience} onChange={(v) => setKey({ ...key, audience: v })} options={AUDIENCES()} aria-label={tr('who tries with the test key')} />
                      <div className="row gap-8">
                        <button className="btn primary" disabled={busy} onClick={saveByHand}>
                          {tr('Save')}
                        </button>
                        <button
                          className="btn ghost sm"
                          onClick={() => {
                            setByHand(false);
                            setKey(NO_KEY);
                          }}
                        >
                          {t.test_key ? tr('or make it from a plan instead') : tr('or make it from a plan')}
                        </button>
                      </div>
                    </div>
                  ))
                )}
                {readOnly && !t.test_key && <div className="faint small">{tr('None')}</div>}
              </Setting>
              {t.type === 'mcp' && (
                <Setting
                  label={tr('LLM of the chat')}
                  help={tr('the OpenAI-compatible endpoint the chat of the portal talks to, to try this MCP server with its tools: its base url, its model, its key — the key stays in the product, the conversations in the browser of the consumers. An AI API of the workspace will do. None: no chat for this server')}
                >
                  <Input value={chat.url} onChange={(v) => setChat({ ...chat, url: v })} mono placeholder="https://llm.example.com/v1" aria-label={tr('base url')} />
                  <div className="row">
                    <Input value={chat.model} onChange={(v) => setChat({ ...chat, model: v })} mono placeholder={tr('model (its default otherwise)')} aria-label={tr('model')} />
                    <Input value={chat.apiKey} onChange={(v) => setChat({ ...chat, apiKey: v })} mono type="password" placeholder={tr('API key')} aria-label={tr('API key')} />
                  </div>
                  {!readOnly && (
                    <div className="row mt-8">
                      <button className="btn primary" disabled={busy} onClick={saveChat}>
                        {tr('Save')}
                      </button>
                    </div>
                  )}
                </Setting>
              )}
            </fieldset>
          </div>
        );
      }}
    </Loader>
  );
}
