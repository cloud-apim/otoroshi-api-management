// A policy group, a shared resource, a dictionary as a file: its declarative document — its draft, its published
// versions, its secrets left out —, for a remote catalog or `otoroshi-apim apply`.
import React from 'react';
import YAML from 'yaml';
import { Icon, Loader, Modal, useLoad } from '../../shared/ui.jsx';
import { CodeView } from '../../shared/code-editor.jsx';
import { useWs } from '../context.jsx';
import { tr, Tr } from '../../shared/i18n.jsx';

const fileOf = (name) => `${String(name || 'document').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'document'}.yaml`;

export function DocumentModal({ path, name, onClose }) {
  const { wapi, ws } = useWs();
  const state = useLoad(() => wapi.get(path), [path]);
  const yaml = state.data ? YAML.stringify(state.data) : '';
  const file = fileOf(name);
  const download = () => {
    const url = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = file;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Modal
      title={tr('Export {0}', [name])}
      size="wide"
      onClose={onClose}
      footer={
        <>
          <span className="grow faint small mono">{file}</span>
          <button className="btn" onClick={onClose}>
            {tr('Close')}
          </button>
          <button className="btn primary" disabled={!yaml} onClick={download}>
            <Icon name="download" /> {tr('Download')}
          </button>
        </>
      }
    >
      <div className="col gap-12">
        <p className="muted small" style={{ margin: 0 }}>
          <Tr
            text={'Its declarative document — its draft and its published versions, its secrets left out: a file of the repository of a remote catalog (Workspace settings › Catalogs), or {0}. Applied elsewhere, a secret left out stays empty until it is given.'}
            args={[<code key="apply">{`otoroshi-apim apply ${ws.slug} -f ${file}`}</code>]}
          />
        </p>
        <Loader state={state}>{() => <CodeView value={yaml} language="yaml" maxHeight={440} ariaLabel={file} />}</Loader>
      </div>
    </Modal>
  );
}

// the button that opens it, beside the other actions of a page
export function ExportButton({ onClick }) {
  return (
    <button className="btn" onClick={onClick} title={tr('the declarative document, for a remote catalog or the command line')}>
      <Icon name="download" /> {tr('Export')}
    </button>
  );
}
