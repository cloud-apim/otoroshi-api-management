// A shared entity created where it is missing — from the backend of an API being edited: the template
// the gateway gives for its kind, named, published at once (written to the gateway) and handed back to
// be chosen. Its versions, what uses it and its later changes are in Shared resources. Offered to the
// producers and the administrators, when the workspace allows shared resources and does not exclude
// the kind.
import React, { useState } from 'react';
import YAML from 'yaml';
import { Callout, Field, Input, Loader, Modal, TextArea, errorMessage, useLoad, useToast } from '../../../shared/ui.jsx';
import { CodeEditor } from '../../../shared/code-editor.jsx';
import { tr, Tr } from '../../../shared/i18n.jsx';
import { useWs } from '../../context.jsx';
import { clearSecrets, parse } from '../SharedResources.jsx';

// what the button says, by field of a backend
const NEW = {
  providers: 'New provider',
  embeddingModels: 'New embedding model',
  imageModels: 'New image model',
  audioModels: 'New audio model',
  moderationModels: 'New moderation model',
  ocrModels: 'New OCR model',
  decisionModels: 'New decision model',
  contexts: 'New preset',
  server: 'New MCP virtual server',
  connection: 'New broker connection',
};
export const newLabel = (refField) => tr(NEW[refField?.field] || 'New shared entity');

// whether the person may create shared entities of a type here: a producer or an administrator, a
// workspace that allows them, a kind neither the product nor its administrators exclude
export function useSharedEntityCreation(readOnly) {
  const { wapi, slug, ws, role, session } = useWs();
  const may = !readOnly && ws?.allow_shared_resources !== false && (['admin', 'producer'].includes(role) || !!session?.user?.is_admin);
  const kinds = useLoad(() => (may ? wapi.get('/shared-entity-kinds') : Promise.resolve([])), [slug, may]);
  return (type) => (may ? (kinds.data || []).find((k) => k.type === type && !k.excluded) || null : null);
}

// the name and the description are fields of their own; where it lands on the gateway (_loc) is the
// location of the workspace, set by the product: the entity holds the rest of the template
const editable = ({ name, description, _loc, ...rest }) => rest;

export function NewSharedEntityModal({ refField, kind, onCreated, onClose }) {
  const { wapi } = useWs();
  const toast = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [text, setText] = useState(null);
  const [busy, setBusy] = useState(false);
  const template = useLoad(async () => {
    const t = await wapi.get(`/shared-resources/template?type=${encodeURIComponent(refField.type)}`);
    setText(YAML.stringify(editable(t || {})));
    return t;
  }, [refField.type]);
  const parsed = text === null ? { value: {} } : parse(text, 'yaml');
  const secrets = parsed.value ? clearSecrets(parsed.value) : [];
  const create = async () => {
    setBusy(true);
    let r;
    try {
      r = await wapi.post('/shared-resources', { name, description, kind: 'gateway-entity', type: refField.type, content: { ...parsed.value, name, ...(description ? { description } : {}) } });
    } catch (e) {
      toast(errorMessage(e), 'error');
      setBusy(false);
      return;
    }
    try {
      await wapi.post(`/shared-resources/${r.id}/publish`, {});
    } catch (e) {
      // created, not published: it waits in Shared resources, not chosen
      toast(tr('{0} created, not published: {1} — Shared resources', [name, errorMessage(e)]), 'error');
      onClose();
      return;
    }
    toast(tr('{0} created and published — written to the gateway', [name]));
    await onCreated(r.id);
  };
  return (
    <Modal
      title={newLabel(refField)}
      onClose={onClose}
      size="wide"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button className="btn primary" disabled={!name.trim() || !!parsed.error || text === null || busy} onClick={create}>
            {tr('Create and publish')}
          </button>
        </>
      }
    >
      <p className="muted small" style={{ marginTop: 0 }}>
        <Tr
          text={'A shared entity of the workspace ({0}), made from the template of the gateway: published at once — written to the gateway — and chosen for this backend. Its versions and its later changes: {1}.'}
          args={[
            <span className="mono">{kind.kind}</span>,
            <strong>{tr('Shared resources')}</strong>,
          ]}
        />
      </p>
      <Field label={tr('Name')}>
        <Input value={name} onChange={setName} autoFocus />
      </Field>
      <Field label={tr('Description')}>
        <TextArea value={description} onChange={setDescription} rows={2} />
      </Field>
      <Loader state={template}>
        {() => (
          <Field label={tr('The entity')} hint={tr('as the gateway reads it, from its template: its id is given by the product, its name and its description are the ones above')}>
            <CodeEditor value={text || ''} onChange={setText} language="yaml" minHeight={260} maxHeight={420} ariaLabel={tr('the entity')} />
          </Field>
        )}
      </Loader>
      {parsed.error && <Callout kind="negative">{parsed.error}</Callout>}
      {secrets.length > 0 && <Callout kind="warning">{tr('{0}: kept in clear in the versions — prefer a vault reference (${vault://…}).', [secrets.slice(0, 4).join(', ')])}</Callout>}
    </Modal>
  );
}
