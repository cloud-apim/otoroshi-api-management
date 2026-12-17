// The decision endpoints of a workspace: the third-party systems the validation of a plan asks over HTTP — an
// ITSM, a CRM, a KYC check —, their requests signed as the webhooks. Its secret shown once at the creation, then
// on demand (the read audited); made anew.
import React, { useState } from 'react';
import { Callout, CopyButton, Empty, Field, Icon, Input, Loader, Modal, errorMessage, useConfirm, useLoad, useToast } from '../../shared/ui.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../shared/lists.jsx';
import { useWs } from '../context.jsx';
import { tr } from '../../shared/i18n.jsx';

function SecretShown({ secret, onClose }) {
  return (
    <Modal
      title={tr('Its secret')}
      onClose={onClose}
      footer={
        <button className="btn primary" onClick={onClose}>
          {tr('Done')}
        </button>
      }
    >
      <div className="col gap-8">
        <p className="muted small">{tr('It signs every request of the product to this system (webhook-signature: v1,…, as Standard Webhooks): check it before deciding.')}</p>
        <div className="row gap-8">
          <code className="mono small grow" style={{ wordBreak: 'break-all' }}>
            {secret}
          </code>
          <CopyButton value={secret} />
        </div>
      </div>
    </Modal>
  );
}

function EndpointForm({ endpoint = null, onClose, onSaved }) {
  const { wapi } = useWs();
  const [name, setName] = useState(endpoint?.name || '');
  const [url, setUrl] = useState(endpoint?.url || '');
  const [error, setError] = useState(null);
  const save = async () => {
    try {
      onSaved(endpoint ? await wapi.put(`/decision-endpoints/${endpoint.id}`, { name, url }) : await wapi.post('/decision-endpoints', { name, url }));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal
      title={endpoint ? tr('The decision endpoint {0}', [endpoint.name]) : tr('New decision endpoint')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button className="btn primary" disabled={!name.trim() || !url.trim()} onClick={save}>
            {endpoint ? tr('Save') : tr('Create')}
          </button>
        </>
      }
    >
      <div className="col gap-12">
        <Field label={tr('Name')}>
          <Input value={name} onChange={setName} placeholder={tr('CRM, KYC, ITSM…')} />
        </Field>
        <Field label={tr('URL')} hint={tr('the request is posted there; it answers {"decision": "accept" | "reject" | "pending"}')}>
          <Input value={url} onChange={setUrl} mono placeholder="https://crm.example.com/apim/decide" />
        </Field>
        {error && <Callout kind="negative">{error}</Callout>}
      </div>
    </Modal>
  );
}

export function DecisionEndpoints() {
  const { wapi, role } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const state = useLoad(() => wapi.get('/decision-endpoints'), []);
  const page = useLocalPaging(state.data, { prefix: 'decisions', size: 10, text: (x) => `${x.name} ${x.url}` });
  const [editing, setEditing] = useState(null);
  const [shown, setShown] = useState(null);
  const admin = role === 'admin';
  const act = async (fn) => {
    try {
      await fn();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <div className="col gap-12">
      <h3 style={{ margin: 0 }}>{tr('Decision endpoints')}</h3>
      <p className="muted small" style={{ margin: 0 }}>
        {tr('The third-party systems a plan validated in steps asks over HTTP — an ITSM, a CRM, a KYC check: the request posted, signed as the webhooks, again while it does not answer, until the deadline of its step. It answers accept or reject — with metadata, limits, a name if it wants —, or pending, then calls back the url it is given.')}
      </p>
      <ListToolbar paging={page} placeholder={tr('search names, urls')} onReload={state.reload} loading={state.loading}>
        {admin && (
          <button className="btn" onClick={() => setEditing('new')}>
            <Icon name="plus" /> {tr('New decision endpoint')}
          </button>
        )}
      </ListToolbar>
      <Loader state={state}>
        {() =>
          page.items.length ? (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{tr('Decision endpoint')}</th>
                      <th>{tr('Secret')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((e) => (
                      <tr key={e.id}>
                        <td>
                          <div className="bold">{e.name}</div>
                          <div className="faint tiny mono">{e.url}</div>
                        </td>
                        <td className="mono small">{e.secret}</td>
                        <td className="right nowrap">
                          {admin && (
                            <>
                              <button className="btn ghost sm" onClick={() => act(async () => setShown((await wapi.post(`/decision-endpoints/${e.id}/secret`)).secret))}>
                                {tr('Show the secret')}
                              </button>
                              <button className="btn ghost sm" onClick={() => setEditing(e)}>
                                {tr('Edit')}
                              </button>
                              <button
                                className="btn ghost sm"
                                onClick={async () =>
                                  (await confirm({ title: tr('Delete {0}?', [e.name]), message: tr('The steps that name it fail when a request reaches them: a producer then decides in their place.'), confirmLabel: tr('Delete'), danger: true })) &&
                                  act(async () => {
                                    await wapi.del(`/decision-endpoints/${e.id}`);
                                    state.reload();
                                  })
                                }
                              >
                                <Icon name="trash" size={13} />
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager paging={page} total={page.total} />
            </div>
          ) : (
            <div className="card">
              <Empty title={state.data?.length ? tr('No decision endpoint matches') : tr('No decision endpoint yet')} icon="plug" />
            </div>
          )
        }
      </Loader>
      {editing && (
        <EndpointForm
          endpoint={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(e) => {
            setEditing(null);
            state.reload();
            if (e.secret && !String(e.secret).includes('••')) setShown(e.secret);
          }}
        />
      )}
      {shown && <SecretShown secret={shown} onClose={() => setShown(null)} />}
    </div>
  );
}
