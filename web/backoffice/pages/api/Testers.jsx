// The testers of an API on the portal, set on the API: its test key — a key of the gateway its team gives, with
// the limits it gave it, which the testers of the portal send for whoever tries without a subscription — and the
// LLM the chat of an MCP server talks to. Applied at once — no snapshot, no deployment —, their secrets sealed in
// the product, never shown again.
import React, { useEffect, useState } from 'react';
import { Input, Loader, Select, Setting, errorMessage, useLoad, useToast } from '../../../shared/ui.jsx';
import { useWs } from '../../context.jsx';
import { tr } from '../../../shared/i18n.jsx';

const NO_KEY = { client_id: '', client_secret: '', audience: 'everyone' };
const NO_CHAT = { url: '', model: '', apiKey: '' };

export function TestersTab({ api, readOnly }) {
  const { wapi } = useWs();
  const toast = useToast();
  const state = useLoad(() => wapi.get(`/apis/${api.id}/testers`), [api.id]);
  const [chat, setChat] = useState(NO_CHAT);
  const [key, setKey] = useState(NO_KEY);
  const [busy, setBusy] = useState(false);
  const show = (t) => {
    setChat(t.chat || NO_CHAT);
    setKey(t.test_key || NO_KEY);
  };
  useEffect(() => {
    if (state.data) show(state.data);
  }, [state.data]);
  const save = async () => {
    setBusy(true);
    try {
      const body = { test_key: key.client_id ? key : null, ...(state.data?.type === 'mcp' ? { chat: chat.url ? chat : null } : {}) };
      show(await wapi.put(`/apis/${api.id}/testers`, body));
      toast(tr('Testers saved'));
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
    setBusy(false);
  };
  return (
    <Loader state={state}>
      {(t) => (
        <div className="card">
          <div className="card-head">
            <h3>{tr('Testers')}</h3>
          </div>
          <fieldset disabled={readOnly} className="ro-fieldset card-body">
            <p className="muted small">{tr('How the portal tries this API. It applies at once: no snapshot, no deployment. The secrets stay in the product.')}</p>
            <Setting
              label={tr('Test key')}
              help={tr('a key of the gateway for this API — the client id and secret of a subscription of your team, with the limits you gave it — that the testers of the portal send for whoever tries it without a subscription: the reference, the composer, the chat. Never shown. Its limits are shared by everyone who tries: keep them small. None: the testers need a subscription')}
            >
              <div className="row">
                <Input value={key.client_id} onChange={(v) => setKey({ ...key, client_id: v })} mono placeholder={tr('client id')} aria-label={tr('client id of the test key')} />
                <Input value={key.client_secret} onChange={(v) => setKey({ ...key, client_secret: v })} mono type="password" placeholder={tr('client secret')} aria-label={tr('client secret of the test key')} />
              </div>
              <Select
                value={key.audience}
                onChange={(v) => setKey({ ...key, audience: v })}
                options={[
                  { value: 'everyone', label: tr('For anyone who sees the API, visitors without an account too') },
                  { value: 'signed_in', label: tr('For the people signed in to the portal') },
                ]}
                aria-label={tr('who tries with the test key')}
              />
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
              </Setting>
            )}
            {!readOnly && (
              <div className="row mt-8">
                <button className="btn primary" disabled={busy} onClick={save}>
                  {tr('Save')}
                </button>
              </div>
            )}
          </fieldset>
        </div>
      )}
    </Loader>
  );
}
