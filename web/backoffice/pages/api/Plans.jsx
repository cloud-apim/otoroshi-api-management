import React, { useEffect, useState } from 'react';
import { useQuery } from '../../../shared/router.jsx';
import { AUTH_LABELS, fmtNumber, fmtWindow } from '../../../shared/lib.js';
import { Badge, Callout, Drawer, Empty, Field, Icon, Input, NumberInput, Seg, Select, Setting, StatusBadge, Switch, TagsInput, TextArea, Tabs, useLoad } from '../../../shared/ui.jsx';
import { api as rootApi, useMetadataFields, useWs } from '../../context.jsx';
import { InsightLinks } from '../../insights.jsx';
import { MetadataForm } from '../../../shared/metadata.jsx';
import { AuthorizationServer, SharedResourcePicker, TrustedCAs, TrustedCaRefs, UsablePicker } from './PlanAuth.jsx';
import { KeysResync, SubscriptionFields, mergeFields } from './SubscriptionFields.jsx';
import { THREAT_DEFAULTS, ThreatProtection } from './PlanThreats.jsx';
import { planText, resourceText } from './tabs.jsx';
import { EndpointChecklist, usePluginEndpoints } from './public.jsx';
import { AccessEditor, accessTabLabel, channelsOf, useAccessOptions } from './Access.jsx';
import { TopUpsEditor } from './TopUps.jsx';
import { StepsEditor } from './Steps.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../../shared/lists.jsx';
import { tr, Tr } from '../../../shared/i18n.jsx';

// the kinds whose extractor can pass on a call with a selection: the others are told apart by the key
const SELECTABLE = ['keyless', 'jwt', 'mtls', 'oauth2-remote'];

const rid = () => `plan_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

// the term of a plan, read: 15 days, 1 month, 2 years
export function termText(t) {
  if (!t?.length) return '';
  const one = t.length === 1;
  if (t.unit === 'day') return one ? tr('{0} day', [1]) : tr('{0} days', [t.length]);
  if (t.unit === 'year') return one ? tr('{0} year', [1]) : tr('{0} years', [t.length]);
  return one ? tr('{0} month', [1]) : tr('{0} months', [t.length]);
}
const RENEWAL_DEFAULTS = { enabled: false, opensDays: 30, graceDays: 30, max: null };
const TERM_DEFAULTS = { length: null, unit: 'month', reminders: [7, 1], renewal: RENEWAL_DEFAULTS };

const AUTH_DEFAULTS = {
  apikey: { readOnly: false, rotation: { enabled: false, everyHours: 744, graceHours: 168 }, validityDays: null, keyReminders: [7, 1] },
  jwt: { verifier: '', clientIdPath: 'client_id' },
  mtls: { regexSubjectDNs: [], regexIssuerDNs: [], clientIdField: 'CN', trustedCAs: [] },
  'oauth2-local': { defaultKeyPair: 'otoroshi-jwt-signing', expiration: 3600 },
  'oauth2-remote': {
    verifier: '',
    clientIdPath: 'client_id',
    fetchUser: false,
    issuer: '',
    audiences: [],
    derive: { enabled: false, discoveryUrl: '', jwksUrl: '', userInfoUrl: '', clientId: '', clientSecret: '', scope: 'openid' },
  },
  keyless: { expr: '${req.ip}' },
};

const AUTH_HELP = () => ({
  apikey: tr('The subscription mints an Otoroshi apikey (client id / secret). Throttling, quotas and path restrictions are enforced on the key.'),
  'oauth2-local': tr('The gateway is the token endpoint (client_credentials). The subscription mints the client id / secret used to get tokens.'),
  jwt: tr('The consumer calls with a JWT validated by an Otoroshi JWT verifier, identified by a claim: only the client_id of a subscribed application is served.'),
  mtls: tr('The consumer is identified by its client certificate (subject / issuer DN): only the client_id of a subscribed application is served.'),
  'oauth2-remote': tr('Tokens issued by a remote IdP, validated through an Otoroshi auth module: only the client_id of a subscribed application is served.'),
  keyless: tr('No credential: an identity is still derived (e.g. from the IP) so the quotas of the plan apply per caller.'),
});

export function newPlan(kind = 'apikey') {
  return {
    id: rid(),
    name: tr('New plan'),
    description: '',
    status: 'staging',
    auth: { kind, config: AUTH_DEFAULTS[kind] },
    selection: [],
    unit: 'calls',
    rateLimit: { enabled: true, calls: 10, windowMs: 1000 },
    quota: { daily: null, monthly: null },
    counterFailure: 'allow',
    circuitBreaker: 'api',
    resourceFilter: { mode: 'all', resources: [] },
    flowRef: null,
    threatProtection: { ...THREAT_DEFAULTS },
    visibility: 'public',
    acl: [],
    subscribable: true,
    validation: 'auto',
    terms: { enabled: false, url: '', pageSlug: '' },
    usageStatement: { enabled: false, required: false, prompt: tr('What do you plan to build with this API?') },
    pricing: { kind: 'free', amount: 0, currency: 'EUR', interval: 'month', provider: 'stripe', priceRef: '', graceDays: 7 },
    term: { ...TERM_DEFAULTS },
    metadata: {},
  };
}

// a quota of a minute, a day, a month, in a few words
const windowsText = (q) => [q?.perMinute && tr('{0} / minute', [fmtNumber(q.perMinute)]), q?.perDay && tr('{0} / day', [fmtNumber(q.perDay)]), q?.perMonth && tr('{0} / month', [fmtNumber(q.perMonth)])].filter(Boolean).join(' · ');

function PlanSummary({ p, draft }) {
  return (
    <div className="col gap-6 small muted">
      <div>
        <Icon name="shield" size={13} /> {tr(AUTH_LABELS[p.auth.kind])}
        {p.selection?.length ? tr(' · with a selection') : ''}
      </div>
      <div>
        <Icon name="chart" size={13} /> {p.rateLimit.enabled ? tr('{0} calls / {1}', [fmtNumber(p.rateLimit.calls), fmtWindow(p.rateLimit.windowMs)]) : tr('no rate limit')}
        {p.quota.daily ? tr(' · {0} / day', [fmtNumber(p.quota.daily)]) : ''}
        {p.quota.monthly ? tr(' · {0} / month', [fmtNumber(p.quota.monthly)]) : ''}
      </div>
      {draft.type === 'mcp' && (p.toolsQuota?.perMinute || p.toolsQuota?.perDay || p.toolsQuota?.perMonth) ? (
        <div>
          <Icon name="plug" size={13} /> {tr('tool calls: {0}', [windowsText(p.toolsQuota)])}
        </div>
      ) : null}
      {draft.type === 'events' && ['published', 'consumed'].some((k) => windowsText(p.eventsQuota?.[k])) ? (
        <div>
          <Icon name="stream" size={13} /> {[windowsText(p.eventsQuota?.published) && tr('published: {0}', [windowsText(p.eventsQuota.published)]), windowsText(p.eventsQuota?.consumed) && tr('consumed: {0}', [windowsText(p.eventsQuota.consumed)])].filter(Boolean).join(' · ')}
        </div>
      ) : null}
      {draft.type === 'ai' && p.aiBudget?.mode && p.aiBudget.mode !== 'none' && (
        <div>
          <Icon name="spark" size={13} />{' '}
          {p.aiBudget.mode === 'reference'
            ? tr('AI budget of the gateway {0}', [p.aiBudget.ref || '—'])
            : tr('AI budget: {0} per {1}, per subscription', [[p.aiBudget.tokens ? tr('{0} tokens', [fmtNumber(p.aiBudget.tokens)]) : null, p.aiBudget.usd ? `$${p.aiBudget.usd}` : null].filter(Boolean).join(' · ') || '—', tr(p.aiBudget.period)])}
        </div>
      )}
      <div>
        <Icon name="api" size={13} />{' '}
        {p.resourceFilter.mode === 'all'
          ? tr('all resources')
          : p.resourceFilter.endpoints?.length
            ? tr('{0} of {1} resources, {2} endpoints', [p.resourceFilter.resources.length, draft.resources.length, p.resourceFilter.endpoints.length])
            : tr('{0} of {1} resources', [p.resourceFilter.resources.length, draft.resources.length])}
        {p.flowRef ? tr(' · + flow {0}', [draft.flows.find((f) => f.id === p.flowRef)?.name || p.flowRef]) : ''}
        {p.threatProtection?.enabled ? tr(' · threat protection') : ''}
      </div>
      <div>
        <Icon name="eye" size={13} /> {tr(p.visibility)} · {p.subscribable ? tr('{0} approval', [tr(p.validation)]) : tr('not subscribable')}
        {p.pricing.kind === 'paid'
          ? p.term?.length
            ? ` · ${tr('{0} {1} for {2}', [p.pricing.amount, p.pricing.currency, termText(p.term)])}`
            : ` · ${p.pricing.amount} ${p.pricing.currency}/${tr(p.pricing.interval)}${p.pricing.usage?.enabled ? tr(' + usage') : ''}`
          : p.pricing.kind === 'quote'
            ? tr(' · on quote')
            : tr(' · free')}
        {p.term?.length && p.pricing.kind !== 'paid' ? ` · ${tr('ends after {0}', [termText(p.term)])}` : ''}
        {p.term?.length && p.term.renewal?.enabled ? ` · ${tr('renewable')}` : ''}
      </div>
    </div>
  );
}

export function PlansTab({ api, draft, setDraft, readOnly, order }) {
  const { slug, wapi } = useWs();
  const apiId = api?.id;
  const [editing, setEditing] = useState(null);
  const [opened, setOpened] = useState(null);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  // a plan opened from a link elsewhere — the budget of a subscription: ?plan=<id>&section=<its tab>
  const [params, setParams] = useQuery();
  useEffect(() => {
    const id = params.get('plan');
    if (!id) return;
    const found = draft.plans.find((p) => p.id === id);
    if (found) {
      setOpened(params.get('section'));
      setEditing(found);
    }
    setParams({ plan: null, section: null });
  }, []);
  const wsFields = useMetadataFields('subscription');
  // what deploying the saved draft would do to the keys of the subscriptions
  const keys = useLoad(() => (apiId ? wapi.get(`/apis/${apiId}/keys-impact`).catch(() => null) : Promise.resolve(null)), [apiId, api?.draft_updated_at]);
  const planName = (id) => draft.plans.find((p) => p.id === id)?.name || id;
  const page = useLocalPaging(draft.plans, { prefix: 'plans', size: 25, text: planText });
  const save = (p) => {
    setDraft((d) => ({ ...d, plans: d.plans.some((x) => x.id === p.id) ? d.plans.map((x) => (x.id === p.id ? p : x)) : [...d.plans, p] }));
    setEditing(null);
  };
  const duplicate = (p) => setEditing({ ...JSON.parse(JSON.stringify(p)), id: rid(), name: `${p.name} (copy)`, status: 'staging' });
  return (
    <div className="col gap-16">
      <div className="row">
        <p className="muted small grow">
          {tr('The policy lives in the plan: adding a tier is a catalogue operation, never an infrastructure one. One API, N plans, N auth mechanisms, on a single set of routes.')}
        </p>
        <button className="btn" onClick={() => setFieldsOpen(true)} title={tr('the metadata fields of the subscriptions of every plan of this API')}>
          <Icon name="key" /> {tr('Subscription metadata')}
          {(draft.subscriptionFields || []).length > 0 && <span className="badge">{draft.subscriptionFields.length}</span>}
          {keys.data?.subscriptions > 0 && <span className="badge warning" title={tr('deploying the saved draft synchronises the keys of {0} subscription(s) again', [keys.data.subscriptions])}>{keys.data.subscriptions}</span>}
        </button>
        {!readOnly && (
          <button className="btn primary" onClick={() => setEditing(newPlan())}>
            <Icon name="plus" /> {tr('Add plan')}
          </button>
        )}
      </div>
      <div>
        <ListToolbar paging={page} placeholder={tr('search plans, auth kinds, statuses')} />
        {draft.plans.length === 0 ? (
          <div className="card">
            <Empty title={tr('No plan')} icon="layers" action={!readOnly && <button className="btn primary" onClick={() => setEditing(newPlan())}>{tr('Add a plan')}</button>}>
              {tr('Without a published plan, the gateway refuses every call to this api: publish a keyless plan for an open api.')}
            </Empty>
          </div>
        ) : page.items.length === 0 ? (
          <div className="card">
            <Empty title={tr('No plan matches')} icon="layers" />
          </div>
        ) : (
          <>
            <div className="grid-3">
              {page.items.map((p) => (
                <div key={p.id} className="card plan-card">
                  <div className="row">
                    <span className="plan-kind">{tr(AUTH_LABELS[p.auth.kind])}</span>
                    <span className="spacer" />
                    <StatusBadge status={p.status} />
                  </div>
                  <h3>{p.name}</h3>
                  {p.description && <p className="small muted">{p.description}</p>}
                  <PlanSummary p={p} draft={draft} />
                  {apiId && (
                    <div className="row mt-8">
                      <InsightLinks slug={slug} context={{ api: apiId, plan: p.id }} size="xs" />
                    </div>
                  )}
                  {!readOnly && (
                    <div className="row mt-8">
                      <button className="btn sm" onClick={() => setEditing(p)}>
                        <Icon name="edit" /> {tr('Edit')}
                      </button>
                      <button className="btn sm ghost" onClick={() => duplicate(p)}>
                        <Icon name="copy" /> {tr('Duplicate')}
                      </button>
                      <span className="spacer" />
                      <button className="btn sm ghost icon" aria-label={tr('delete plan')} onClick={() => setDraft((d) => ({ ...d, plans: d.plans.filter((x) => x.id !== p.id) }))}>
                        <Icon name="trash" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="mt-16">
              <Pager paging={page} total={page.total} />
            </div>
          </>
        )}
      </div>
      {editing && <PlanEditor value={editing} draft={draft} api={api} section={opened} onSave={save} onClose={() => (setEditing(null), setOpened(null))} />}
      {fieldsOpen && (
        <ApiSubscriptionFields
          draft={draft}
          wsFields={wsFields}
          readOnly={readOnly}
          keys={keys.data}
          planName={planName}
          onApply={(v) => {
            setDraft((d) => ({ ...d, subscriptionFields: v }));
            setFieldsOpen(false);
          }}
          onClose={() => setFieldsOpen(false)}
        />
      )}
    </div>
  );
}

// the metadata fields of the subscriptions of every plan of the api, in a window of their own: edited
// there, applied to the draft as a plan is
function ApiSubscriptionFields({ draft, wsFields, readOnly, keys, planName, onApply, onClose }) {
  const [fields, setFields] = useState(draft.subscriptionFields || []);
  return (
    <Drawer
      title={tr('Subscription metadata')}
      subtitle={tr('every plan of this API')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {readOnly ? tr('Close') : tr('Cancel')}
          </button>
          {!readOnly && (
            <button className="btn primary" onClick={() => onApply(fields)}>
              {tr('Apply to the draft')}
            </button>
          )}
        </>
      }
    >
      <p className="muted small" style={{ marginTop: 0 }}>
        {tr('The fields of the subscriptions of every plan of this API, beside the workspace’s (Workspace settings › Metadata); a plan adds its own. A field asked in the request form, or written in hard; given a name on the key, its value lands in the metadata of the keys of the gateway — published and deployed with the API.')}
      </p>
      {keys?.subscriptions > 0 && (
        <KeysResync count={keys.subscriptions} plans={keys.plans.map(planName)} when={tr('The metadata on the key of the saved draft differ from the ones running: deploying it synchronises these subscriptions again.')} />
      )}
      <SubscriptionFields level="api" fields={fields} inherited={mergeFields([{ origin: 'workspace', fields: wsFields }])} readOnly={readOnly} onChange={setFields} />
    </Drawer>
  );
}

const USAGE_DEFAULTS = { enabled: false, priceRef: '', meterEventName: '', counts: 'success', unitAmount: 0 };

// the usage part of a paid plan: its calls counted by the product, billed by a metered price at Stripe
function UsagePricing({ usage, currency, onChange }) {
  const u = { ...USAGE_DEFAULTS, ...(usage || {}) };
  return (
    <>
      <Setting
        label={tr('Usage price')}
        help={tr('the calls of each subscription counted from the computed path and pushed in batches to a meter of Stripe, whose metered price bills them; with a price of 0 above, the plan is billed by its usage only')}
      >
        <Switch checked={u.enabled} onChange={(v) => onChange({ enabled: v })} label={tr('Bill the usage')} />
      </Setting>
      {u.enabled && (
        <>
          <Setting label={tr('Metered price')} help={tr('the price at Stripe that bills the usage (price_…), metered by the meter below')}>
            <Input value={u.priceRef} onChange={(v) => onChange({ priceRef: v })} mono placeholder={tr('price_…')} />
          </Setting>
          <Setting label={tr('Meter event name')} help={tr('the event name of the meter at Stripe the usage is pushed to')}>
            <Input value={u.meterEventName} onChange={(v) => onChange({ meterEventName: v })} mono placeholder="api_calls" />
          </Setting>
          <Setting label={tr('Counted calls')} help={tr('success: the calls answered below 400 · served: every call the gateway served, below 500, a 429 of the quotas aside')}>
            <Seg
              value={u.counts}
              onChange={(v) => onChange({ counts: v })}
              options={[
                { value: 'success', label: tr('success') },
                { value: 'served', label: tr('served') },
              ]}
            />
          </Setting>
          <Setting label={tr('Price of a call, shown')} help={tr('what the portal shows; the price billed is the one of the metered price at Stripe — keep them equal')}>
            <div className="row">
              <NumberInput value={u.unitAmount} onChange={(v) => onChange({ unitAmount: v })} />
              <span className="muted">{tr('{0} per call', [currency])}</span>
            </div>
          </Setting>
        </>
      )}
    </>
  );
}

// a list of whole numbers, typed separated by commas: the days before an end, the shares of a quota
function NumbersInput({ value, onChange, placeholder, ariaLabel }) {
  const [text, setText] = useState((value || []).join(', '));
  return (
    <Input
      value={text}
      onChange={(v) => {
        setText(v);
        onChange(v.split(/[,\s]+/).map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x)));
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
    />
  );
}

// a fixed term for the subscriptions of a plan, and the days before its end the consumer is told
function PlanTerm({ term, paid, onChange }) {
  const t = { ...TERM_DEFAULTS, ...(term || {}) };
  const r = { ...RENEWAL_DEFAULTS, ...(t.renewal || {}) };
  const setRenewal = (patch) => onChange({ renewal: { ...r, ...patch } });
  const [days, setDays] = useState((t.reminders || []).join(', '));
  const on = t.length > 0;
  return (
    <Setting
      label={tr('Term')}
      help={tr('its subscriptions expire that long after they start — at once, on acceptance, or once paid —, their keys disabled on the gateway and kept. Every kind of plan, unlike the validity of an apikey. Changing it applies to the new subscriptions only')}
    >
      <Switch checked={on} onChange={(v) => onChange({ length: v ? t.length || 1 : null })} label={tr('A fixed term')} />
      {on && (
        <>
          <div className="row">
            <NumberInput value={t.length} onChange={(v) => onChange({ length: v })} aria-label={tr('Length of the term')} />
            <Select
              value={t.unit}
              onChange={(v) => onChange({ unit: v })}
              style={{ width: 120 }}
              aria-label={tr('Unit of the term')}
              options={[
                { value: 'day', label: tr('days') },
                { value: 'month', label: tr('months') },
                { value: 'year', label: tr('years') },
              ]}
            />
          </div>
          <Field label={tr('Tell the consumer (days before the end)')} hint={tr('separated by commas: 7, 1 by default')}>
            <Input
              value={days}
              onChange={(v) => {
                setDays(v);
                onChange({ reminders: v.split(/[,\s]+/).map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x)) });
              }}
              placeholder="7, 1"
            />
          </Field>
          {paid && <div className="small muted">{tr('Paid: the price of the plan is paid once for the whole term (see Pricing).')}</div>}
          <Switch checked={!!r.enabled} onChange={(v) => setRenewal({ enabled: v })} label={tr('Renewable from the portal')} />
          {r.enabled && (
            <div className="col gap-6">
              <div className="row wrap">
                <Field label={tr('Opens (days before the end)')}>
                  <NumberInput value={r.opensDays} onChange={(v) => setRenewal({ opensDays: v })} />
                </Field>
                <Field label={tr('Possible (days after the end)')}>
                  <NumberInput value={r.graceDays} onChange={(v) => setRenewal({ graceDays: v })} />
                </Field>
                <Field label={tr('Renewals at most')}>
                  <NumberInput value={r.max} onChange={(v) => setRenewal({ max: v || null })} placeholder={tr('no limit')} />
                </Field>
              </div>
              <div className="small muted">
                {tr('Another term, the same keys: renewed early, it starts at the end of the current one; once ended, at the renewal.')}
                {paid ? ` ${tr('Paid first, through a Checkout.')}` : ''}
              </div>
            </div>
          )}
        </>
      )}
    </Setting>
  );
}

// the quotas of a plan counted by the plugin of an extension: a minute, a day, a month — empty, no limit
function WindowQuotas({ label, help, value, onChange }) {
  const q = { perMinute: null, perDay: null, perMonth: null, ...(value || {}) };
  const set = (k) => (v) => onChange({ ...q, [k]: v });
  return (
    <Setting label={label} help={help}>
      <div className="row">
        <Field label={tr('Per minute')}>
          <NumberInput value={q.perMinute} onChange={set('perMinute')} placeholder={tr('unlimited')} />
        </Field>
        <Field label={tr('Daily')}>
          <NumberInput value={q.perDay} onChange={set('perDay')} placeholder={tr('unlimited')} />
        </Field>
        <Field label={tr('Monthly')}>
          <NumberInput value={q.perMonth} onChange={set('perMonth')} placeholder={tr('unlimited')} />
        </Field>
      </div>
    </Setting>
  );
}

// the AI budget of a plan of an AI inference api: what each subscription may spend, described here — the
// product derives the budget of the gateway — or a budget of the gateway referenced
const BUDGET_PERIODS = ['hour', 'day', 'week', 'month', 'year'];
function AiBudgetSetting({ value, budgets, onChange }) {
  const b = { mode: 'none', ref: '', period: 'month', tokens: null, usd: null, action: 'block', ...(value || {}) };
  const set = (patch) => onChange({ ...b, ...patch });
  return (
    <Setting label={tr('AI budget')} help={tr('what each subscription may spend, in tokens and in dollars, over a period — each one its own counter. A week is 7 days, a month 30 days.')}>
      <Seg
        value={b.mode}
        onChange={(v) => set({ mode: v })}
        options={[
          { value: 'none', label: tr('None') },
          { value: 'described', label: tr('Described here') },
          { value: 'reference', label: tr('A budget of the gateway') },
        ]}
      />
      {b.mode === 'described' && (
        <div className="col gap-8">
          <div className="row">
            <Field label={tr('Tokens')}>
              <NumberInput value={b.tokens} onChange={(v) => set({ tokens: v })} placeholder={tr('unlimited')} />
            </Field>
            <Field label={tr('Dollars')}>
              <NumberInput value={b.usd} onChange={(v) => set({ usd: v })} placeholder={tr('unlimited')} step="0.01" />
            </Field>
            <Field label={tr('Per')}>
              <Select value={b.period} onChange={(v) => set({ period: v })} options={BUDGET_PERIODS.map((x) => ({ value: x, label: tr(x) }))} style={{ minWidth: 120 }} />
            </Field>
          </div>
          <Switch checked={b.action === 'block'} onChange={(v) => set({ action: v ? 'block' : 'soft' })} label={tr('Refuse the calls of a subscription that spent its budget (else they go on, and an alert is raised)')} />
          <TopUpsEditor value={b.topUps} onChange={(v) => set({ topUps: v })} />
        </div>
      )}
      {b.mode === 'reference' && (
        <>
          <Select value={b.ref} onChange={(v) => set({ ref: v })} options={[{ value: '', label: tr('choose…') }, ...budgets.map((x) => ({ value: x.id, label: x.name }))]} />
          <div className="hint">{tr('an AI budget of the gateway usable in the workspace: the keys of the subscriptions name it — it reads them if it says so (extract_from_apikey_meta), and counts them apart by its own partition')}</div>
        </>
      )}
    </Setting>
  );
}

function PlanEditor({ value, draft, api, section: openedAt, onSave, onClose }) {
  const [p, setP] = useState(value);
  const [section, setSection] = useState(openedAt || 'general');
  // what the keys of an API of an extension may use: its models, its tools and scopes, its channels
  const rights = accessTabLabel(draft.type);
  const accessOptions = useAccessOptions(rights ? api?.id : null);
  // what its plans may reference on the gateway: the entities usable in the workspace
  const { wapi, slug, ws } = useWs();
  // the languages of the portal: a price on quote is labelled in each, the default first
  const portalLanguages = (() => {
    const langs = ws?.portal?.languages?.length ? ws.portal.languages : ['en'];
    const def = langs.includes(ws?.portal?.defaultLanguage) ? ws.portal.defaultLanguage : langs[0];
    return [def, ...langs.filter((l) => l !== def)];
  })();
  const refs = useLoad(() => wapi.get('/gateway-references').catch(() => ({ jwtVerifiers: [], authModules: [], keyPairs: [], cas: [] })), [slug]);
  const subFields = useMetadataFields('subscription');
  const metaFields = useMetadataFields('plan');
  const set = (patch) => setP((x) => ({ ...x, ...patch }));
  const setIn = (key, patch) => setP((x) => ({ ...x, [key]: { ...x[key], ...patch } }));
  const setAuthConfig = (patch) => setP((x) => ({ ...x, auth: { ...x.auth, config: { ...x.auth.config, ...patch } } }));
  // an apikey or oauth2-local plan is told apart by its key: it takes no selection
  const kindChange = (kind) => setP((x) => ({ ...x, auth: { kind, config: AUTH_DEFAULTS[kind] }, selection: SELECTABLE.includes(kind) ? x.selection || [] : [] }));
  const sameKind = draft.plans.filter((x) => x.id !== p.id && ['published', 'deprecated'].includes(x.status) && x.auth.kind === p.auth.kind);
  const setSelection = (i, patch) => set({ selection: p.selection.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  // the resources a plan can be restricted to, searched and paged in the drawer (out of the url)
  const resPage = useLocalPaging(draft.resources, { local: true, size: 25, text: (r) => resourceText(r, draft) });
  // the endpoints of the plugins of its typed resources: a plan may give access to some of them only
  const endpoints = usePluginEndpoints(draft);
  const endpointsOf = (rid) => (p.resourceFilter.endpoints || []).filter((e) => e.resource === rid).map((e) => e.endpoint);
  const setEndpointsOf = (rid, keys) => setIn('resourceFilter', { endpoints: [...(p.resourceFilter.endpoints || []).filter((e) => e.resource !== rid), ...keys.map((endpoint) => ({ resource: rid, endpoint }))] });
  const windows = [
    { value: 1000, label: tr('second') },
    { value: 60000, label: tr('minute') },
    { value: 3600000, label: tr('hour') },
    { value: 86400000, label: tr('day') },
  ];
  return (
    <Drawer
      title={value.name}
      subtitle={`plan ${value.id}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button className="btn primary" onClick={() => onSave(p)}>
            {tr('Apply to the draft')}
          </button>
        </>
      }
    >
      <Tabs
        value={section}
        onChange={setSection}
        tabs={[
          { id: 'general', label: tr('General') },
          { id: 'access', label: tr('Access') },
          ...(rights ? [{ id: 'rights', label: rights }] : []),
          { id: 'limits', label: tr('Limits') },
          { id: 'security', label: tr('Threat protection') },
          { id: 'catalogue', label: tr('Catalogue & approval') },
          { id: 'pricing', label: tr('Pricing') },
          { id: 'subscriptions', label: tr('Subscription metadata') },
        ]}
      />
      {section === 'rights' && (
        <div className="col gap-8 mt-16">
          <p className="muted small" style={{ margin: 0 }}>
            {tr('What the keys of its subscriptions may use, written on them and enforced by the gateway — as the studios of the extensions set it on a key. A subscription may have its own.')}
          </p>
          <AccessEditor type={draft.type} value={p.access || {}} onChange={(v) => set({ access: v })} options={{ ...(accessOptions.data || {}), channels: channelsOf(draft) }} />
        </div>
      )}
      {section === 'subscriptions' && (
        <div className="col gap-8 mt-16">
          <p className="muted small" style={{ margin: 0 }}>
            {tr('The fields of the subscriptions of this plan, beside the workspace’s and the API’s: one of the same key takes their place. Given a name on the key, a value — asked, or written in hard — lands in the metadata of the keys of the gateway.')}
          </p>
          <SubscriptionFields
            level="plan"
            fields={p.subscriptionFields || []}
            inherited={mergeFields([
              { origin: 'workspace', fields: subFields },
              { origin: 'api', fields: draft.subscriptionFields || [] },
            ])}
            onChange={(v) => set({ subscriptionFields: v })}
          />
        </div>
      )}
      {section === 'general' && (
        <div>
          <Setting label={tr('Name')}>
            <Input value={p.name} onChange={(v) => set({ name: v })} />
          </Setting>
          <Setting label={tr('Description')} help={tr('shown to consumers on the portal')}>
            <TextArea value={p.description} onChange={(v) => set({ description: v })} rows={3} />
          </Setting>
          <Setting label={tr('Status')} help={tr('staging: not enforced, not subscribable · published · deprecated: closed to new subscriptions, its consumers keep calling · closed: Otoroshi deletes the keys of its subscriptions')}>
            <Select value={p.status} onChange={(v) => set({ status: v })} options={['staging', 'published', 'deprecated', 'closed']} />
          </Setting>
          <Setting label={tr('Plan plugins')} help={tr("a flow of this api added on top of the route's flow for the consumers of this plan (ApiPlanPlugins.flow_ref)")}>
            <Select value={p.flowRef || ''} onChange={(v) => set({ flowRef: v || null })} options={[{ value: '', label: tr('none') }, ...draft.flows.map((f) => ({ value: f.id, label: f.name }))]} />
          </Setting>
          {metaFields.length > 0 && (
            <Setting label={tr('Metadata')} help={tr('typed fields declared for the plans of this workspace — never projected')}>
              <MetadataForm fields={metaFields} values={p.metadata} onChange={(v) => set({ metadata: v })} />
            </Setting>
          )}
        </div>
      )}
      {section === 'security' && <ThreatProtection value={p.threatProtection} onChange={(v) => set({ threatProtection: v })} />}
      {section === 'access' && (
        <div>
          <Setting label={tr('Auth mechanism')} help={AUTH_HELP()[p.auth.kind]}>
            <Select value={p.auth.kind} onChange={kindChange} options={Object.entries(AUTH_LABELS).map(([value, label]) => ({ value, label: tr(label) }))} />
          </Setting>
          {p.auth.kind === 'apikey' && (
            <>
              <Setting label={tr('Read only')} help={tr('the key only allows GET, HEAD and OPTIONS')}>
                <Switch checked={p.auth.config.readOnly} onChange={(v) => setAuthConfig({ readOnly: v })} />
              </Setting>
              <Setting label={tr('Key validity (days)')} help={tr('each key expires that many days after it is first enabled: the subscription, or its acceptance. Empty: no expiry')}>
                <NumberInput value={p.auth.config.validityDays} onChange={(v) => setAuthConfig({ validityDays: v })} placeholder={tr('no expiry')} />
              </Setting>
              {Number(p.auth.config.validityDays) > 0 && (
                <Setting label={tr('Tell before a key expires')} help={tr('the days before the end of a key its consumer is told, as for a term — separated by commas: 7, 1 by default')}>
                  <NumbersInput value={p.auth.config.keyReminders ?? [7, 1]} onChange={(v) => setAuthConfig({ keyReminders: v })} placeholder="7, 1" ariaLabel={tr('Tell before a key expires')} />
                </Setting>
              )}
              <Setting label={tr('Secret rotation')} help={tr('Otoroshi rotates the secret itself, with a grace period where both work')}>
                <Switch checked={p.auth.config.rotation?.enabled} onChange={(v) => setAuthConfig({ rotation: { ...p.auth.config.rotation, enabled: v } })} label={tr('Rotate automatically')} />
                {p.auth.config.rotation?.enabled && (
                  <div className="row">
                    <Field label={tr('every (hours)')}>
                      <NumberInput value={p.auth.config.rotation.everyHours} onChange={(v) => setAuthConfig({ rotation: { ...p.auth.config.rotation, everyHours: v } })} />
                    </Field>
                    <Field label={tr('grace (hours)')}>
                      <NumberInput value={p.auth.config.rotation.graceHours} onChange={(v) => setAuthConfig({ rotation: { ...p.auth.config.rotation, graceHours: v } })} />
                    </Field>
                  </div>
                )}
              </Setting>
            </>
          )}
          {['jwt', 'oauth2-remote'].includes(p.auth.kind) && <SharedResourcePicker config={p.auth.config} setAuthConfig={setAuthConfig} />}
          {p.auth.kind === 'jwt' && p.auth.config.sharedResource?.id && (
            <>
              <Setting label={tr('Expected audience')} help={tr('the aud a token must carry: the audience of this api at the authorization server')}>
                <Input value={p.auth.config.derive?.audience || ''} onChange={(v) => setAuthConfig({ derive: { ...(p.auth.config.derive || {}), audience: v } })} mono />
              </Setting>
              <Setting label={tr('Client id claim')} help={tr("where the consumer's client_id is read in the token")}>
                <Input value={p.auth.config.clientIdPath} onChange={(v) => setAuthConfig({ clientIdPath: v })} mono />
              </Setting>
            </>
          )}
          {p.auth.kind === 'jwt' && !p.auth.config.sharedResource?.id && (
            <Setting label={tr('Token validation')} help={tr('describe how the tokens are validated and the product derives the Otoroshi JWT verifier, keeps it reconciled and removes it with the api — or reference an existing one')}>
              <Seg
                value={p.auth.config.derive?.enabled ? 'derive' : 'reference'}
                onChange={(v) => setAuthConfig({ derive: { kind: 'jwks', header: 'Authorization', prefix: 'Bearer ', size: 256, ...(p.auth.config.derive || {}), enabled: v === 'derive' } })}
                options={[{ value: 'derive', label: tr('Describe it') }, { value: 'reference', label: tr('Reference a verifier') }]}
              />
              {p.auth.config.derive?.enabled && (
                <>
                  <Select
                    value={p.auth.config.derive.kind}
                    onChange={(v) => setAuthConfig({ derive: { ...p.auth.config.derive, kind: v } })}
                    options={[{ value: 'jwks', label: tr('Signed by the IdP — keys from a JWKS url') }, { value: 'hmac', label: tr('HMAC shared secret') }]}
                  />
                  {p.auth.config.derive.kind === 'jwks' ? (
                    <Input value={p.auth.config.derive.jwksUrl} onChange={(v) => setAuthConfig({ derive: { ...p.auth.config.derive, jwksUrl: v } })} mono placeholder={tr('https://idp/.well-known/jwks.json')} />
                  ) : (
                    <Input value={p.auth.config.derive.secret} onChange={(v) => setAuthConfig({ derive: { ...p.auth.config.derive, secret: v } })} mono type="password" placeholder={tr('secret, or a vault reference ${vault://…}')} />
                  )}
                  <div className="row">
                    <Input value={p.auth.config.derive.issuer} onChange={(v) => setAuthConfig({ derive: { ...p.auth.config.derive, issuer: v } })} mono placeholder={tr('expected issuer (iss)')} />
                    <Input value={p.auth.config.derive.audience} onChange={(v) => setAuthConfig({ derive: { ...p.auth.config.derive, audience: v } })} mono placeholder={tr('expected audience (aud)')} />
                  </div>
                </>
              )}
            </Setting>
          )}
          {p.auth.kind === 'oauth2-remote' && <AuthorizationServer config={p.auth.config} setAuthConfig={setAuthConfig} authModules={refs.data?.authModules} shared={!!p.auth.config.sharedResource?.id} />}
          {p.auth.kind === 'jwt' && !p.auth.config.derive?.enabled && !p.auth.config.sharedResource?.id && (
            <>
              <Setting label={tr('JWT verifier')} help={tr('infrastructure of the gateway the plan references')}>
                <UsablePicker value={p.auth.config.verifier} onChange={(v) => setAuthConfig({ verifier: v })} options={refs.data?.jwtVerifiers} kind="JwtVerifier" ariaLabel={tr('JWT verifier')} />
              </Setting>
              <Setting label={tr('Client id claim')} help={tr("where the consumer's client_id is read in the token")}>
                <Input value={p.auth.config.clientIdPath} onChange={(v) => setAuthConfig({ clientIdPath: v })} mono />
              </Setting>
            </>
          )}
          {p.auth.kind === 'mtls' && (
            <>
              <TrustedCAs value={p.auth.config.trustedCAs || []} onChange={(v) => setAuthConfig({ trustedCAs: v })} />
              <TrustedCaRefs value={p.auth.config.trustedCaRefs || []} onChange={(v) => setAuthConfig({ trustedCaRefs: v })} options={refs.data?.cas} />
              {!(p.auth.config.trustedCAs || []).length && !(p.auth.config.trustedCaRefs || []).length && (
                <Callout kind="warning">{tr('Without a trusted CA, the plan accepts a client certificate from any authority the gateway trusts, JDK CAs included.')}</Callout>
              )}
              <Setting label={tr('Allowed issuer DNs')} help={tr("Java regexes on the issuer DN in Otoroshi's form (OU=…, O=…, CN=…, C=…). Both lists, when given, must match")}>
                <TagsInput value={p.auth.config.regexIssuerDNs} onChange={(v) => setAuthConfig({ regexIssuerDNs: v })} />
              </Setting>
              <Setting label={tr('Allowed subject DNs')} help={tr('Java regexes on the subject DN. Both lists, when given, must match')}>
                <TagsInput value={p.auth.config.regexSubjectDNs} onChange={(v) => setAuthConfig({ regexSubjectDNs: v })} />
              </Setting>
              <Setting label={tr('Client id field')} help={tr('the certificate field used as client id')}>
                <Input value={p.auth.config.clientIdField} onChange={(v) => setAuthConfig({ clientIdField: v })} mono placeholder={tr('CN')} />
              </Setting>
            </>
          )}
          {p.auth.kind === 'oauth2-local' && (
            <>
              <Setting label={tr('Signing key pair')}>
                <UsablePicker
                  value={p.auth.config.defaultKeyPair}
                  onChange={(v) => setAuthConfig({ defaultKeyPair: v })}
                  builtIn={[{ id: 'otoroshi-jwt-signing', name: tr('otoroshi-jwt-signing — the key pair of the gateway') }]}
                  options={(refs.data?.keyPairs || []).filter((k) => k.id !== 'otoroshi-jwt-signing')}
                  kind="Certificate"
                  ariaLabel={tr('signing key pair')}
                />
              </Setting>
              <Setting label={tr('Token lifetime (s)')}>
                <NumberInput value={p.auth.config.expiration} onChange={(v) => setAuthConfig({ expiration: v })} />
              </Setting>
            </>
          )}
          {p.auth.kind === 'keyless' && (
            <Setting label={tr('Caller identity')} help={tr('an expression language value the quotas are counted against')}>
              <Input value={p.auth.config.expr} onChange={(v) => setAuthConfig({ expr: v })} mono />
            </Setting>
          )}
          {SELECTABLE.includes(p.auth.kind) && (
            <Setting
              label={tr('Selection')}
              help={tr('the calls this plan applies to, when another {0} plan of the api can identify the same callers: conditions on the request, the claims of the token, the client certificate or the client id ($.request.headers.x-tier, $.token.tier, $.certificate.subject_dn, $.client_id), all of which must hold. A value can be Regex(…), Contains(…), Not(…).{1}', [p.auth.kind, sameKind.length ? tr(' {0} other {1} plan(s) are served on this api: the first plan in the order of the plans that identifies a caller wins.', [sameKind.length, p.auth.kind]) : ''])}
            >
              {p.selection.map((c, i) => (
                <div key={i} className="row">
                  <Input value={c.path} onChange={(v) => setSelection(i, { path: v })} mono placeholder={tr('$.token.tier')} aria-label={tr('path')} />
                  <Input value={c.value} onChange={(v) => setSelection(i, { value: v })} mono placeholder={tr('gold')} aria-label={tr('value')} />
                  <button className="btn sm ghost icon" aria-label={tr('remove the condition')} onClick={() => set({ selection: p.selection.filter((_, j) => j !== i) })}>
                    <Icon name="trash" />
                  </button>
                </div>
              ))}
              <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => set({ selection: [...p.selection, { path: '', value: '' }] })}>
                <Icon name="plus" /> {tr('Add a condition')}
              </button>
            </Setting>
          )}
        </div>
      )}
      {section === 'limits' && (
        <div>
          {draft.type === 'ai' && <AiBudgetSetting value={p.aiBudget} budgets={refs.data?.aiBudgets || []} onChange={(v) => set({ aiBudget: v })} />}
          {draft.type === 'mcp' && (
            <WindowQuotas
              label={tr('Tool calls')}
              help={tr('what each subscription may call of the tools of the server; the other messages of the protocol (initialize, tools/list…) count as calls only. Counted by the LLM extension, the day and the month in UTC')}
              value={p.toolsQuota}
              onChange={(v) => set({ toolsQuota: v })}
            />
          )}
          {draft.type === 'events' && (
            <>
              <WindowQuotas
                label={tr('Events published')}
                help={tr('what each subscription may publish; an event over the quota is not published, its result says so. Counted by the Event Brokers extension, the day and the month in UTC')}
                value={p.eventsQuota?.published}
                onChange={(v) => set({ eventsQuota: { ...p.eventsQuota, published: v } })}
              />
              <WindowQuotas
                label={tr('Events consumed')}
                help={tr('what each subscription may consume; a stream of events ends when its quota is reached')}
                value={p.eventsQuota?.consumed}
                onChange={(v) => set({ eventsQuota: { ...p.eventsQuota, consumed: v } })}
              />
            </>
          )}
          <Setting label={tr('Rate limit')} help={tr('per credential — a credential has its own quotas, nothing is pooled')}>
            <Switch checked={p.rateLimit.enabled} onChange={(v) => setIn('rateLimit', { enabled: v })} label={tr('Limit the rate')} />
            {p.rateLimit.enabled && (
              <div className="row">
                <NumberInput value={p.rateLimit.calls} onChange={(v) => setIn('rateLimit', { calls: v })} style={{ width: 140 }} />
                <span className="muted">{tr('calls per')}</span>
                <Select value={p.rateLimit.windowMs} onChange={(v) => setIn('rateLimit', { windowMs: Number(v) })} options={windows} style={{ width: 140 }} />
              </div>
            )}
          </Setting>
          <Setting label={tr('Quotas')} help={tr('empty = unlimited. On a leader/worker cluster the quota is global, within a few seconds of synchronisation.')}>
            <div className="row">
              <Field label={tr('Daily')}>
                <NumberInput value={p.quota.daily} onChange={(v) => setIn('quota', { daily: v })} placeholder={tr('unlimited')} />
              </Field>
              <Field label={tr('Monthly')}>
                <NumberInput value={p.quota.monthly} onChange={(v) => setIn('quota', { monthly: v })} placeholder={tr('unlimited')} />
              </Field>
            </div>
          </Setting>
          <Setting
            label={tr('Tell as a quota is spent')}
            help={tr('the shares (%) of its quotas — of calls, of tool calls, of events — and of its AI budget at which the consumer of a subscription is told, once a day or a month each — separated by commas: 80, 100 by default; empty: never')}
          >
            <NumbersInput value={p.usageWarnings ?? [80, 100]} onChange={(v) => set({ usageWarnings: v })} placeholder="80, 100" ariaLabel={tr('Tell as a quota is spent')} />
          </Setting>
          <Setting label={tr('Resource filtering')} help={tr('the resources this plan gives access to, projected as the restrictions of its consumers')}>
            <Select value={p.resourceFilter.mode} onChange={(v) => setIn('resourceFilter', { mode: v })} options={[{ value: 'all', label: tr('All resources') }, { value: 'only', label: tr('Only some resources') }]} />
            {p.resourceFilter.mode === 'only' && (
              <div className="col gap-6">
                <ListToolbar paging={resPage} placeholder={tr('search names, paths, methods, backends, flows')} />
                {resPage.items.map((r) => (
                  <div key={r.id} className="col gap-6">
                    <label className="checkbox small">
                      <input
                        type="checkbox"
                        checked={p.resourceFilter.resources.includes(r.id)}
                        onChange={(e) => setIn('resourceFilter', { resources: e.target.checked ? [...p.resourceFilter.resources, r.id] : p.resourceFilter.resources.filter((x) => x !== r.id) })}
                      />
                      {r.name} <span className="mono faint">{(r.methods.length ? r.methods : ['*']).join(' ')} {r.path}</span>
                    </label>
                    {/* a typed resource not given whole: some endpoints of its plugin */}
                    {!p.resourceFilter.resources.includes(r.id) && endpoints[r.backendId]?.length > 0 && (
                      <div style={{ marginLeft: 24 }}>
                        <div className="faint tiny" style={{ marginBottom: 4 }}>
                          {tr('or some endpoints of its backend:')}
                        </div>
                        <EndpointChecklist endpoints={endpoints[r.backendId]} value={endpointsOf(r.id)} onChange={(keys) => setEndpointsOf(r.id, keys)} />
                      </div>
                    )}
                  </div>
                ))}
                {resPage.items.length ? <Pager paging={resPage} total={resPage.total} /> : <span className="faint small">{resPage.q ? tr('No resource matches') : tr('No resource')}</span>}
                {p.auth.kind === 'oauth2-local' && <Callout kind="warning">{tr('The gateway gives the keys of an oauth2-local plan no restrictions: on this plan the filter is not enforced.')}</Callout>}
              </div>
            )}
          </Setting>
          <Setting label={tr('Counter failure strategy')} help={tr('when the distributed quota counter is unreachable: availability or protection? Not the same answer for an open free tier and a contractual one.')}>
            <Select value={p.counterFailure} onChange={(v) => set({ counterFailure: v })} options={[{ value: 'allow', label: tr('Let the call pass') }, { value: 'deny', label: tr('Refuse the call') }]} />
          </Setting>
          <Setting label={tr('Circuit breaker granularity')} help={tr('per subscription: each consumer gets its own circuit breaker, so that one consumer making the backend fail does not open it for everyone')}>
            <Select value={p.circuitBreaker} onChange={(v) => set({ circuitBreaker: v })} options={[{ value: 'api', label: tr('Per API') }, { value: 'subscription', label: tr('Per subscription') }]} />
          </Setting>
        </div>
      )}
      {section === 'catalogue' && (
        <div>
          <Callout kind="info">{tr('Nothing in this section is projected on the gateway: it belongs to the portal.')}</Callout>
          <Setting label={tr('Visibility')} help={tr('who sees this plan on the portal')}>
            <Select
              value={p.visibility}
              onChange={(v) => set({ visibility: v })}
              options={[
                { value: 'public', label: tr('Public') },
                { value: 'authenticated', label: tr('Authenticated') },
                { value: 'semi_public', label: tr('Listed, open on request') },
                { value: 'restricted', label: tr('Restricted (ACL tags)') },
              ]}
            />
            {['restricted', 'semi_public'].includes(p.visibility) && <TagsInput value={p.acl} onChange={(v) => set({ acl: v })} placeholder={tr('user:…, team:…, role:…')} />}
            {p.visibility === 'semi_public' && <div className="faint small">{tr('Listed on the portal; its applications subscribe once their team asked for the access and obtained it — or its tags give it.')}</div>}
          </Setting>
          <Setting label={tr('Subscribable')} help={tr('an internal tier can be visible but not subscribable')}>
            <Switch checked={p.subscribable} onChange={(v) => set({ subscribable: v })} />
          </Setting>
          <Setting label={tr('Approval')} help={tr('automatic: the key is issued at once · manual: a producer reviews the request · in steps: the team, external validators by email, third-party systems over HTTP, in order')}>
            <Select
              value={p.validation}
              onChange={(v) => set({ validation: v, ...(v === 'steps' && !(p.steps || []).length ? { steps: [{ id: `step_${Date.now().toString(36)}`, kind: 'review', name: '' }] } : {}) })}
              options={[
                { value: 'auto', label: tr('Automatic') },
                { value: 'manual', label: tr('Manual review') },
                { value: 'steps', label: tr('In steps') },
              ]}
            />
            {p.validation === 'steps' && <StepsEditor steps={p.steps || []} onChange={(steps) => set({ steps })} />}
            {p.validation !== 'auto' && (
              <div className="row gap-8">
                <NumberInput value={p.requestDays ?? 30} onChange={(v) => set({ requestDays: v })} min={1} max={365} style={{ width: 90 }} aria-label={tr('days before a request expires')} />
                <span className="faint small">{tr('days: a request not decided by then expires')}</span>
              </div>
            )}
          </Setting>
          <PlanTerm term={p.term} paid={p.pricing.kind === 'paid'} onChange={(patch) => set({ term: { ...TERM_DEFAULTS, ...(p.term || {}), ...patch } })} />
          <Setting label={tr('Terms of use')} help={tr('the subscriber must accept them')}>
            <Switch checked={p.terms.enabled} onChange={(v) => setIn('terms', { enabled: v })} label={tr('Require terms acceptance')} />
            {p.terms.enabled && <Input value={p.terms.url} onChange={(v) => setIn('terms', { url: v })} placeholder={tr('https://… or a documentation page slug')} />}
          </Setting>
          <Setting label={tr('Usage statement')} help={tr('ask the subscriber what they plan to do with the api')}>
            <Switch checked={p.usageStatement.enabled} onChange={(v) => setIn('usageStatement', { enabled: v })} label={tr('Ask for a usage statement')} />
            {p.usageStatement.enabled && (
              <>
                <Input value={p.usageStatement.prompt} onChange={(v) => setIn('usageStatement', { prompt: v })} />
                <Switch checked={p.usageStatement.required} onChange={(v) => setIn('usageStatement', { required: v })} label={tr('Required')} />
              </>
            )}
          </Setting>
        </div>
      )}
      {section === 'pricing' && (
        <div>
          <Callout kind="info">
            {tr('The product decides access; Stripe decides the money, on the Stripe account the workspace links (Workspace settings › Payments). A paid subscription waits for the payment before its key is projected. Frozen in the snapshot: changing a price is a publication.')}
          </Callout>
          <Setting label={tr('Pricing')}>
            <Select
              value={p.pricing.kind}
              onChange={(v) => (v === 'quote' && p.validation === 'auto' ? set({ pricing: { ...p.pricing, kind: v }, validation: 'manual' }) : setIn('pricing', { kind: v }))}
              options={[
                { value: 'free', label: tr('Free') },
                { value: 'paid', label: tr('Paid') },
                { value: 'quote', label: tr('On quote') },
              ]}
            />
          </Setting>
          {p.pricing.kind === 'quote' && (
            <>
              <Callout kind="info">{tr('A price agreed with each consumer, outside the product: never billed by the payment provider. Its subscriptions are always reviewed — manual validation or steps.')}</Callout>
              <Setting label={tr('What the portal shows')} help={tr('in each language of the portal; empty, the portal says "Custom pricing". One text alone is shown in every language')}>
                <div className="col gap-6">
                  {portalLanguages.map((lang) => (
                    <div key={lang} className="row">
                      <span className="mono small faint" style={{ width: 24 }}>
                        {lang}
                      </span>
                      <Input
                        value={typeof p.pricing.label === 'string' ? (lang === portalLanguages[0] ? p.pricing.label : '') : p.pricing.label?.[lang] || ''}
                        onChange={(v) => {
                          const current = typeof p.pricing.label === 'string' ? { [portalLanguages[0]]: p.pricing.label } : { ...(p.pricing.label || {}) };
                          if (v) current[lang] = v;
                          else delete current[lang];
                          setIn('pricing', { label: current });
                        }}
                        placeholder={tr('e.g. From 499 € / month')}
                        aria-label={tr('label of the price ({0})', [lang])}
                      />
                    </div>
                  ))}
                </div>
              </Setting>
            </>
          )}
          {p.pricing.kind === 'paid' && p.term?.length > 0 && (
            <>
              <Callout kind="info">
                {tr('A plan with a term is paid once for it, through a Checkout: the subscription starts once paid and expires at the end of its term. Nothing renews it by itself, and its usage is not billed.')}
              </Callout>
              <Setting label={tr('Price')}>
                <div className="row">
                  <NumberInput value={p.pricing.amount} onChange={(v) => setIn('pricing', { amount: v })} />
                  <Select value={p.pricing.currency} onChange={(v) => setIn('pricing', { currency: v })} options={['EUR', 'USD', 'GBP', 'CHF']} style={{ width: 100 }} />
                  <span className="muted">{tr('for {0}, paid once', [termText(p.term)])}</span>
                </div>
              </Setting>
              <Setting label={tr('Provider price reference')} help={tr('a one-time price at Stripe (price_…): empty, Stripe is given the price of the plan — its amount, its currency')}>
                <Input value={p.pricing.priceRef} onChange={(v) => setIn('pricing', { priceRef: v })} mono placeholder={tr('price_…')} />
              </Setting>
            </>
          )}
          {p.pricing.kind === 'paid' && !(p.term?.length > 0) && (
            <>
              <Setting label={tr('Price')}>
                <div className="row">
                  <NumberInput value={p.pricing.amount} onChange={(v) => setIn('pricing', { amount: v })} />
                  <Select value={p.pricing.currency} onChange={(v) => setIn('pricing', { currency: v })} options={['EUR', 'USD', 'GBP', 'CHF']} style={{ width: 100 }} />
                  <span className="muted">{tr('per')}</span>
                  <Select value={p.pricing.interval} onChange={(v) => setIn('pricing', { interval: v })} options={['month', 'year']} style={{ width: 110 }} />
                </div>
              </Setting>
              <Setting label={tr('Provider price reference')} help={tr('a price at Stripe (price_…): empty, Stripe is given the price of the plan — its amount, its currency, its interval')}>
                <Input value={p.pricing.priceRef} onChange={(v) => setIn('pricing', { priceRef: v })} mono placeholder={tr('price_…')} />
              </Setting>
              <Setting label={tr('Grace period (days)')} help={tr('after a failed payment, before the key is disabled')}>
                <NumberInput value={p.pricing.graceDays} onChange={(v) => setIn('pricing', { graceDays: v })} />
              </Setting>
              <UsagePricing usage={p.pricing.usage} currency={p.pricing.currency} onChange={(patch) => setIn('pricing', { usage: { ...USAGE_DEFAULTS, ...(p.pricing.usage || {}), ...patch } })} />
            </>
          )}
        </div>
      )}
    </Drawer>
  );
}
