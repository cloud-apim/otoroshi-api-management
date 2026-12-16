// The metadata a subscription is given by hand, outside its fields: names and values its keys carry — the
// gateway copies the metadata of a subscription on the keys it mints for it, where a plugin or the backend
// reads them (${apikey.metadata.<name>}). Saved, its keys are synchronised again when what they carry
// changes: Otoroshi rebuilds them, their secrets unchanged.
import React, { useState } from 'react';
import { Icon, Input, errorMessage, useConfirm, useToast } from '../../../shared/ui.jsx';
import { tr } from '../../../shared/i18n.jsx';
import { useWs } from '../../context.jsx';

const rowsOf = (values) => Object.entries(values || {}).map(([name, value]) => ({ name, value }));
const objectOf = (rows) => Object.fromEntries(rows.filter((r) => r.name.trim() && r.value !== '').map((r) => [r.name.trim(), r.value]));

export function OwnMetadata({ sub, canManage, onSaved }) {
  const { wapi } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState(() => rowsOf(sub.own_metadata));
  const [busy, setBusy] = useState(false);
  const saved = objectOf(rowsOf(sub.own_metadata));
  const now = objectOf(rows);
  const dirty = JSON.stringify(Object.entries(now).sort()) !== JSON.stringify(Object.entries(saved).sort());
  const names = rows.map((r) => r.name.trim()).filter(Boolean);
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  const set = (i, patch) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    setBusy(true);
    try {
      // what lands on its keys changes, and it has keys: said before they are rebuilt
      const dry = await wapi.put(`/subscriptions/${sub.id}/own-metadata?dry_run=true`, now);
      if (dry.resync) {
        const changed = Object.keys({ ...dry.key_metadata.before, ...dry.key_metadata.after }).filter((k) => dry.key_metadata.before[k] !== dry.key_metadata.after[k]);
        const ok = await confirm({
          title: tr('Synchronise its keys again?'),
          message: tr('{0} on its keys changes. Saving synchronises this subscription again: Otoroshi rebuilds its keys with their new metadata. The application keeps calling with the same client id and secret, and reads the new value in the metadata of its key.', [changed.join(', ')]),
          confirmLabel: tr('Save and synchronise its keys'),
        });
        if (!ok) return;
      }
      const res = await wapi.put(`/subscriptions/${sub.id}/own-metadata`, now);
      toast(res.resync ? tr('Metadata saved — its keys are synchronised again') : tr('Metadata saved'));
      onSaved?.();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col gap-6">
      <div className="small bold">{tr('Its own, on its keys')}</div>
      <p className="faint small" style={{ margin: 0 }}>
        {tr('Names and values given by hand, outside its fields: its keys carry them, where a plugin or the backend reads them (${apikey.metadata.<name>}). The names the gateway, its extensions and the product put there are theirs.')}
      </p>
      {rows.map((r, i) => (
        <div key={i} className="row gap-6">
          <Input value={r.name} onChange={(v) => set(i, { name: v })} placeholder={tr('name')} mono aria-label={tr('name')} style={{ maxWidth: 220 }} disabled={!canManage} />
          <Input value={r.value} onChange={(v) => set(i, { value: v })} placeholder={tr('value')} aria-label={tr('value')} disabled={!canManage} />
          {canManage && (
            <button className="btn sm ghost" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} aria-label={tr('remove')} title={tr('remove')}>
              <Icon name="trash" size={14} />
            </button>
          )}
        </div>
      ))}
      {!rows.length && <p className="faint small" style={{ margin: 0 }}>{tr('None.')}</p>}
      {twice.length > 0 && <p className="negative-text small">{tr('{0}: given twice', [[...new Set(twice)].join(', ')])}</p>}
      {canManage && (
        <div className="row gap-8">
          <button className="btn sm" onClick={() => setRows((rs) => [...rs, { name: '', value: '' }])}>
            <Icon name="plus" size={14} /> {tr('Add an entry')}
          </button>
          {dirty && (
            <>
              <button className="btn sm primary" disabled={busy || twice.length > 0} onClick={save}>
                {tr('Save its metadata')}
              </button>
              <button className="btn sm ghost" disabled={busy} onClick={() => setRows(rowsOf(sub.own_metadata))}>
                {tr('Cancel')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
