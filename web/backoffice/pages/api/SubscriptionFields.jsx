// The metadata fields of the subscriptions of an API, or of one of its plans: declared in its draft,
// beside the workspace's (Workspace settings › Metadata) — the plan's take the place of the API's,
// which take the place of the workspace's, by their key. A field may write its value in hard — every
// subscription has it, nobody gives it — and give it a name on the key: its value then lands in the
// metadata of the keys of the gateway, where the application reads it with the identity of its caller.
import React, { useState } from 'react';
import { Badge, Callout, Field, Icon, Input, Modal, Select, Switch, TagsInput } from '../../../shared/ui.jsx';
import { MetadataForm } from '../../../shared/metadata.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../../shared/lists.jsx';
import { tr, Tr } from '../../../shared/i18n.jsx';

const TYPES = ['string', 'text', 'number', 'boolean', 'date', 'url', 'email', 'enum'];
const ORIGINS = { workspace: () => tr('workspace'), api: () => tr('API'), plan: () => tr('plan') };
const isFixed = (f) => f?.value !== undefined && f?.value !== null && f?.value !== '';
// a value computed for each subscription, from what it belongs to: ${team.name}, ${user.email}…
const isComputed = (f) => typeof f?.computed === 'string' && f.computed.trim() !== '';
const shown = (v) => (v === true ? tr('yes') : v === false ? tr('no') : String(v));

// the fields of the levels above, merged as the product merges them
export function mergeFields(levels) {
  const out = [];
  for (const { origin, fields } of levels) {
    for (const f of fields || []) {
      const i = out.findIndex((x) => x.key === f.key);
      const field = { ...f, origin };
      if (i >= 0) out[i] = { ...field, overrides: out[i].origin };
      else out.push(field);
    }
  }
  return out;
}

// what a field does: asked, required, written in hard, on the key
export function FieldFlags({ f }) {
  return (
    <span className="row wrap gap-4">
      {f.required && !isFixed(f) && !isComputed(f) && <Badge kind="warning">{tr('required')}</Badge>}
      {f.portal && !isFixed(f) && !isComputed(f) && <Badge kind="accent">{tr('asked')}</Badge>}
      {isFixed(f) && (
        <Badge kind="info">
          <Tr text={'= {0}'} args={[shown(f.value)]} />
        </Badge>
      )}
      {isComputed(f) && (
        <Badge kind="info" title={tr('computed for each subscription')}>
          <span className="mono">{f.computed}</span>
        </Badge>
      )}
      {f.key_name && (
        <Badge kind="positive" title={tr('its value lands in the metadata of the keys of the gateway')}>
          <Icon name="key" size={11} /> {f.key_name}
        </Badge>
      )}
    </span>
  );
}

// a change that rebuilds the keys of the subscriptions whose fields compute from it: asked first, with how many
export async function confirmKeys(confirm, count) {
  if (!count) return true;
  return confirm({
    title: tr('The keys of {0} subscription(s) will be synchronised again', [count]),
    message: tr('Their fields computed read what changes: Otoroshi rebuilds their keys with the new values — the applications keep calling with the same client ids and secrets, and read the new values in the metadata of their keys.'),
    confirmLabel: tr('Save'),
  });
}

// the subscriptions whose keys a change rebuilds: said before it is made, in plain words
export function KeysResync({ count, plans = [], when }) {
  if (!count) return null;
  return (
    <Callout kind="warning" title={tr('The keys of {0} subscription(s) will be synchronised again', [count])}>
      {when} {tr('Otoroshi rebuilds their keys with their new metadata: the applications keep calling with the same client ids and secrets, and read the new values in the metadata of their keys.')}
      {plans.length > 0 && <div className="small mt-4">{tr('Plans concerned: {0}', [plans.join(', ')])}</div>}
    </Callout>
  );
}

const fieldText = (f) => `${f.key} ${f.label || ''} ${f.type} ${f.origin || ''} ${f.key_name || ''} ${f.value ?? ''} ${f.computed || ''} ${f.help || ''}`;

export function SubscriptionFields({ fields = [], onChange, readOnly = false, inherited = [], level }) {
  const [editing, setEditing] = useState(null);
  const own = fields || [];
  // both lists searched and paged, in the window they are shown in
  const above = useLocalPaging(inherited, { local: true, size: 10, text: fieldText });
  const mine = useLocalPaging(own.map((f, i) => ({ ...f, _i: i })), { local: true, size: 10, text: fieldText });
  return (
    <div className="col gap-8">
      {inherited.length > 0 && (
        <>
        <ListToolbar paging={above} placeholder={tr('search the fields from above')} />
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{tr('From above')}</th>
                <th>{tr('Type')}</th>
                <th>{tr('Flags')}</th>
              </tr>
            </thead>
            <tbody>
              {above.items.map((f) => {
                const replaced = own.some((x) => x.key === f.key);
                return (
                  <tr key={`in-${f.key}`} className={replaced ? 'faint' : ''}>
                    <td>
                      <span className="mono small">{f.key}</span> <span className="small">{f.label}</span>{' '}
                      <Badge>{ORIGINS[f.origin]?.() || f.origin}</Badge>
                      {replaced && (
                        <span className="small">
                          {' '}
                          <Tr text={'— replaced by the {0}’s below'} args={[ORIGINS[level]?.() || level]} />
                        </span>
                      )}
                    </td>
                    <td className="small">{f.type}</td>
                    <td>
                      <FieldFlags f={f} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pager paging={above} total={above.total} />
        </>
      )}
      {own.length > 0 ? (
        <>
        <ListToolbar paging={mine} placeholder={level === 'plan' ? tr('search the fields of this plan') : tr('search the fields of this API')} />
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{level === 'plan' ? tr('Of this plan') : tr('Of this API')}</th>
                <th>{tr('Type')}</th>
                <th>{tr('Flags')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {mine.items.map(({ _i: i, ...f }) => (
                <tr key={`own-${f.key}-${i}`}>
                  <td>
                    <span className="mono small">{f.key}</span> <span className="small">{f.label}</span>
                    {inherited.some((x) => x.key === f.key) && (
                      <span className="small faint">
                        {' '}
                        <Tr text={'takes the place of the {0}’s'} args={[ORIGINS[inherited.find((x) => x.key === f.key).origin]?.()]} />
                      </span>
                    )}
                  </td>
                  <td className="small">{f.type === 'enum' ? tr('enum ({0})', [(f.options || []).join(', ')]) : f.type}</td>
                  <td>
                    <FieldFlags f={f} />
                  </td>
                  <td className="actions">
                    {!readOnly && (
                      <>
                        <button className="btn ghost sm icon" aria-label={tr('edit')} onClick={() => setEditing({ ...f, _index: i })}>
                          <Icon name="edit" />
                        </button>
                        <button className="btn ghost sm icon" aria-label={tr('remove')} onClick={() => onChange(own.filter((_, j) => j !== i))}>
                          <Icon name="trash" />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager paging={mine} total={mine.total} />
        </>
      ) : (
        <p className="faint small" style={{ margin: 0 }}>
          {level === 'plan' ? tr('No field of its own: its subscriptions have the fields above.') : tr('No field of its own: its subscriptions have the fields of the workspace, and of their plan.')}
        </p>
      )}
      {!readOnly && (
        <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setEditing({ key: '', label: '', type: 'string', options: [], required: false, portal: true, help: '', _new: true })}>
          <Icon name="plus" /> {tr('Add a field')}
        </button>
      )}
      {editing && (
        <FieldModal
          value={editing}
          taken={own.filter((_, j) => j !== editing._index).map((f) => f.key)}
          onClose={() => setEditing(null)}
          onApply={(f) => {
            onChange(editing._new ? [...own, f] : own.map((x, j) => (j === editing._index ? f : x)));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

// a field: its key, its type, whether it is asked; a value written in hard; its name on the key
export function FieldModal({ value, taken = [], onClose, onApply, title }) {
  const [f, setF] = useState(value);
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const keyOk = /^[a-z][a-z0-9_.-]*$/.test(f.key || '');
  const dup = taken.includes(f.key);
  const fixed = isFixed(f);
  const computed = isComputed(f);
  return (
    <Modal
      title={title || (value._new ? tr('New field') : tr('Field {0}', [value.key]))}
      onClose={onClose}
      footer={
        <button
          className="btn primary"
          disabled={!keyOk || dup || (f.type === 'enum' && !(f.options || []).length)}
          onClick={() => {
            const { _new, _index, ...clean } = f;
            const out = { ...clean, label: clean.label || clean.key, options: clean.type === 'enum' ? clean.options || [] : [] };
            if (!isFixed(out)) delete out.value;
            if (!isComputed(out)) delete out.computed;
            else {
              out.computed = out.computed.trim();
              out.portal = false;
              out.required = false;
            }
            if (!out.key_name) delete out.key_name;
            onApply(out);
          }}
        >
          {tr('Apply')}
        </button>
      }
    >
      <div className="grid-2">
        <Field label={tr('Key')} hint={dup ? tr('another field of this list has this key') : tr('lowercase, stable: it is what the api and the exports carry')} error={f.key && !keyOk ? tr('lowercase letters, digits, _ . -') : null}>
          <Input value={f.key} onChange={(v) => set({ key: v })} mono />
        </Field>
        <Field label={tr('Label')}>
          <Input value={f.label} onChange={(v) => set({ label: v })} />
        </Field>
      </div>
      <div className="grid-2">
        <Field label={tr('Type')}>
          <Select value={f.type} onChange={(v) => set({ type: v, value: undefined })} options={TYPES} />
        </Field>
        {f.type === 'enum' ? (
          <Field label={tr('Options')}>
            <TagsInput value={f.options || []} onChange={(v) => set({ options: v })} />
          </Field>
        ) : (
          <div />
        )}
      </div>
      <Field label={tr('Help')}>
        <Input value={f.help || ''} onChange={(v) => set({ help: v })} />
      </Field>
      {!computed && (
        <Field label={tr('Written in hard')} hint={tr('a value every subscription has: nobody is asked for it, nobody changes it on a subscription. Empty: given by the requester, or by the producers.')}>
          <MetadataForm fields={[{ ...f, key: 'value', label: tr('Value'), help: '', required: false }]} values={{ value: f.value }} onChange={(v) => set({ value: v.value })} />
        </Field>
      )}
      {!fixed && (
        <Field
          label={tr('Computed')}
          hint={tr('a value computed for each subscription from what it belongs to, again when that changes: ${application.name}, ${application.client_id}, ${application.metadata.<key>}, ${team.name}, ${team.metadata.<key>}, ${user.email}, ${user.name}, ${user.metadata.<key>} (the person who asked for it, their membership), ${api.name}, ${api.version}, ${api.metadata.<key>}, ${plan.name}, ${plan.metadata.<key>}, ${subscription.name}. Nobody is asked for it; an email lands on a key only when a field says so.')}
        >
          <Input value={f.computed || ''} onChange={(v) => set({ computed: v })} mono placeholder={'${team.name}'} />
        </Field>
      )}
      {!fixed && !computed && (
        <div className="row gap-24">
          <Switch checked={!!f.required} onChange={(v) => set({ required: v })} label={tr('Required')} />
          <Switch checked={!!f.portal} onChange={(v) => set({ portal: v })} label={tr('Asked in the request form')} />
        </div>
      )}
      <Field
        label={tr('On the key as')}
        hint={tr('the name its value takes in the metadata of the keys of the gateway — the application reads it there with the identity of its caller. Empty: it stays in the product.')}
      >
        <Input value={f.key_name || ''} onChange={(v) => set({ key_name: v.trim() })} mono placeholder={tr('tier')} />
      </Field>
    </Modal>
  );
}
