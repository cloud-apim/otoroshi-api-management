import React, { useState } from 'react';
import { useQuery } from '../../shared/router.jsx';
import { fmtDate, fmtNumber } from '../../shared/lib.js';
import { Badge, Dropdown, Empty, Icon, Loader, Modal, useLoad } from '../../shared/ui.jsx';
import { CodeView } from '../../shared/code-editor.jsx';
import { useWs } from '../context.jsx';
import { PageHead } from '../layout.jsx';
import { ListToolbar, Pager, usePaging } from '../../shared/lists.jsx';
import { TimeframePicker, timeframe } from './Observability.jsx';
import { tr, Tr } from '../../shared/i18n.jsx';

const FORMATS = [
  { format: 'csv', label: () => tr('CSV') },
  { format: 'xlsx', label: () => tr('Spreadsheet (.xlsx)') },
  { format: 'json', label: () => tr('JSON, the events as they are') },
];

// audit is a first-level entry, without a padlock. Its filters — a period, an action prefix, a search —
// are in the url, and an export downloads what the list shows, every page of it
export function AuditPage() {
  const { wapi, slug } = useWs();
  const [params, setParams] = useQuery();
  const action = params.get('action') || '';
  const tf = timeframe(params, 'all');
  const paging = usePaging({ size: 50 });
  const filter = () => {
    const q = new URLSearchParams();
    if (action) q.set('action', action);
    if (tf.from) q.set('from', tf.from);
    if (tf.to) q.set('to', tf.to);
    return q;
  };
  const state = useLoad(() => wapi.get(`/audit?${paging.query}&${filter()}`), [slug, action, tf.range, tf.ms ? '' : `${tf.from}|${tf.to}`, paging.key]);
  const download = (format) => {
    const q = filter();
    if (paging.q) q.set('q', paging.q);
    q.set('format', format);
    return `/backoffice/api/workspaces/${slug}/audit/export?${q}`;
  };
  const [open, setOpen] = useState(null);
  const total = state.data?.total;
  return (
    <div className="page">
      <PageHead
        title={tr('Audit')}
        sub={tr('Every write of the admin api, and the reads that touch personal data or secrets (request logs, credentials). Written by the api itself: nothing escapes it.')}
        actions={
          <Dropdown
            align="right"
            width={300}
            trigger={({ toggle }) => (
              <button className="btn" onClick={toggle} disabled={!total}>
                <Icon name="download" /> {tr('Export')}
              </button>
            )}
          >
            <div className="faint small" style={{ padding: '6px 8px' }}>
              {total > 50000 ? tr('The 50 000 most recent of the {0} events listed — narrow the period for the others', [fmtNumber(total)]) : tr('The {0} events listed, every page', [fmtNumber(total || 0)])}
            </div>
            {FORMATS.map((f) => (
              <a key={f.format} className="btn ghost sm" style={{ width: '100%', justifyContent: 'flex-start' }} href={download(f.format)} download>
                <Icon name="download" /> {f.label()}
              </a>
            ))}
            <div className="faint tiny" style={{ padding: '6px 8px' }}>
              {tr('An export is itself in the audit trail.')}
            </div>
          </Dropdown>
        }
      />
      <ListToolbar paging={paging} placeholder={tr('search actions, summaries, people, entities')} onReload={state.reload} loading={state.loading}>
        <input className="input" style={{ maxWidth: 240 }} placeholder={tr('action prefix: api., subscription.…')} value={action} onChange={(e) => setParams({ action: e.target.value, page: null })} aria-label={tr('filter by action prefix')} />
        <TimeframePicker params={params} setParams={setParams} resetPage={{ page: null }} fallback="all" />
      </ListToolbar>
      <Loader state={state}>
        {(page) =>
          page.items.length ? (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{tr('When')}</th>
                      <th>{tr('Who')}</th>
                      <th>{tr('Action')}</th>
                      <th>{tr('What')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((e) => (
                      <tr key={e.id} className="clickable" onClick={() => setOpen(e)}>
                        <td className="nowrap muted small">{fmtDate(e.at)}</td>
                        <td className="small">
                          {e.actor?.email} <span className="faint tiny"><Tr text={'via {0}'} args={[e.actor?.via]} /></span>
                        </td>
                        <td>
                          <Badge kind={e.action.endsWith('.read') ? 'info' : e.action.includes('delete') || e.action.includes('reject') ? 'negative' : ''}>{e.action}</Badge>
                        </td>
                        <td className="small">{e.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager paging={paging} total={page.total} />
            </div>
          ) : (
            <div className="card">
              <Empty title={paging.q || action || tf.from ? tr('No event matches') : tr('No event')} icon="audit" />
            </div>
          )
        }
      </Loader>
      {open && (
        <Modal title={open.action} size="wide" onClose={() => setOpen(null)}>
          <CodeView value={open} maxHeight={600} ariaLabel={tr('audit event')} />
        </Modal>
      )}
    </div>
  );
}
