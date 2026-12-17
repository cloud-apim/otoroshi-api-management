// The testers of an API on the portal, set on the API: the LLM the chat of an MCP server talks to. Applied at
// once — no snapshot, no deployment —, its key sealed in the product, never shown again.
import React, { useEffect, useState } from 'react';
import { Input, Loader, Setting, errorMessage, useLoad, useToast } from '../../../shared/ui.jsx';
import { useWs } from '../../context.jsx';
import { tr } from '../../../shared/i18n.jsx';

export function TestersTab({ api, readOnly }) {
  const { wapi } = useWs();
  const toast = useToast();
  const state = useLoad(() => wapi.get(`/apis/${api.id}/testers`), [api.id]);
  const [chat, setChat] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (state.data) setChat(state.data.chat || { url: '', model: '', apiKey: '' });
  }, [state.data]);
  const save = async () => {
    setBusy(true);
    try {
      const next = await wapi.put(`/apis/${api.id}/testers`, { chat: chat?.url ? chat : null });
      setChat(next.chat || { url: '', model: '', apiKey: '' });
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
            {t.type === 'mcp' ? (
              <Setting
                label={tr('LLM of the chat')}
                help={tr('the OpenAI-compatible endpoint the chat of the portal talks to, to try this MCP server with its tools: its base url, its model, its key — the key stays in the product, the conversations in the browser of the consumers. An AI API of the workspace will do. None: no chat for this server')}
              >
                <Input value={chat?.url} onChange={(v) => setChat({ ...chat, url: v })} mono placeholder="https://llm.example.com/v1" aria-label={tr('base url')} />
                <div className="row">
                  <Input value={chat?.model} onChange={(v) => setChat({ ...chat, model: v })} mono placeholder={tr('model (its default otherwise)')} aria-label={tr('model')} />
                  <Input value={chat?.apiKey} onChange={(v) => setChat({ ...chat, apiKey: v })} mono type="password" placeholder={tr('API key')} aria-label={tr('API key')} />
                </div>
              </Setting>
            ) : (
              <p className="faint small">{tr('Nothing to set for this API yet.')}</p>
            )}
            {!readOnly && t.type === 'mcp' && (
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
