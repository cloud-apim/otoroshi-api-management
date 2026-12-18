import React, { useState } from 'react';
import { fmtDate } from '../../../shared/lib.js';
import { Callout, Input, Modal, Select, TextArea, errorMessage, useConfirm, useToast } from '../../../shared/ui.jsx';
import { useWs } from '../../context.jsx';
import { tr } from '../../../shared/i18n.jsx';

const FOLLOWS = () => tr('Every version of the API goes, with its requests to review, the conversations about it and the application of its test key; both teams are told.');

// a team picked among many: searched, the first 200 shown
function TeamPicker({ teams, value, onChange, none = false }) {
  const [q, setQ] = useState('');
  const options = teams.filter((t) => `${t.name} ${t.id}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 200);
  return (
    <>
      <Input value={q} onChange={setQ} placeholder={tr('search teams')} aria-label={tr('search teams')} />
      <Select
        value={value}
        onChange={onChange}
        aria-label={tr('team')}
        options={[{ value: '', label: options.length || none ? tr('Choose a team') : tr('No other team') }, ...(none ? [{ value: '-', label: tr('no team — the administrators answer') }] : []), ...options.map((t) => ({ value: t.id, label: t.name }))]}
      />
    </>
  );
}

// the team of the API changed at once: to a team of the person, any for an administrator, or to none
function ChangeTeamModal({ api, choices, onClose, onDone }) {
  const { wapi } = useWs();
  const toast = useToast();
  const [team, setTeam] = useState('');
  const [error, setError] = useState(null);
  const change = async () => {
    try {
      await wapi.put(`/apis/${api.id}`, { team_id: team === '-' ? null : team });
      toast(team === '-' ? tr('{0} has no team any more', [api.name]) : tr('{0} moved to {1}', [api.name, choices.change.find((t) => t.id === team)?.name]));
      onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal
      title={tr('Change the team of {0}', [api.name])}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button className="btn primary" disabled={!team} onClick={change}>
            {tr('Change')}
          </button>
        </>
      }
    >
      <div className="col gap-12">
        <p className="muted">{FOLLOWS()}</p>
        <p className="muted small">{tr('One of your teams; to give it to a team you are not in, hand it over: its owners accept it.')}</p>
        <TeamPicker teams={choices.change} value={team} onChange={setTeam} none={choices.none} />
        {error && <Callout kind="negative">{errorMessage(error)}</Callout>}
      </div>
    </Modal>
  );
}

// handed over to another team: its owners — or an administrator — accept or decline, the API stays meanwhile
function HandOverModal({ api, choices, onClose, onDone }) {
  const { wapi } = useWs();
  const toast = useToast();
  const [team, setTeam] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState(null);
  const ask = async () => {
    try {
      await wapi.post(`/apis/${api.id}/transfer`, { team_id: team, message });
      toast(tr('Handed over to {0}: its owners accept or decline it', [choices.hand_over.find((t) => t.id === team)?.name]));
      onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal
      title={tr('Hand {0} over to another team', [api.name])}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button className="btn primary" disabled={!team} onClick={ask}>
            {tr('Hand over')}
          </button>
        </>
      }
    >
      <div className="col gap-12">
        <p className="muted">{tr('The owners of the team accept it or decline it; until then it stays with {0}.', [api.team_name || tr('no team')])}</p>
        <p className="muted small">{FOLLOWS()}</p>
        <TeamPicker teams={choices.hand_over} value={team} onChange={setTeam} />
        <TextArea value={message} onChange={setMessage} rows={3} placeholder={tr('a word for its owners (optional)')} aria-label={tr('message')} />
        {error && <Callout kind="negative">{errorMessage(error)}</Callout>}
      </div>
    </Modal>
  );
}

// in the settings of the API: its team, every version of it, and what the person may do with it
export function OwningTeam({ api, reload, dirty }) {
  const [open, setOpen] = useState(null);
  const choices = api.team_choices || { change: [], none: false, hand_over: [] };
  const busy = dirty ? tr('save the draft first') : '';
  return (
    <div className="col gap-8">
      <div className="row gap-8 wrap">
        <strong>{api.team_name || tr('no team')}</strong>
        {(choices.change.length > 0 || choices.none) && (
          <button className="btn sm" disabled={dirty} title={busy} onClick={() => setOpen('change')}>
            {tr('Change the team')}
          </button>
        )}
        {choices.hand_over.length > 0 && !api.transfer && (
          <button className="btn sm" disabled={dirty} title={busy} onClick={() => setOpen('hand')}>
            {tr('Hand over…')}
          </button>
        )}
      </div>
      {api.transfer && <span className="muted small">{tr('Handed over to {0}, waiting for its owners', [api.transfer.to.name])}</span>}
      {open === 'change' && <ChangeTeamModal api={api} choices={choices} onClose={() => setOpen(null)} onDone={() => (setOpen(null), reload())} />}
      {open === 'hand' && <HandOverModal api={api} choices={choices} onClose={() => setOpen(null)} onDone={() => (setOpen(null), reload())} />}
    </div>
  );
}

// on the page of the API, while a hand-over waits: accepted or declined by the owners of the team that takes
// it, cancelled by the producers who asked
export function TransferCallout({ api, reload }) {
  const { wapi } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const [declining, setDeclining] = useState(false);
  const [answer, setAnswer] = useState('');
  const t = api.transfer;
  if (!t) return null;
  const act = async (fn, done) => {
    try {
      await fn();
      toast(done);
      reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const accept = async () => {
    if (!(await confirm({ title: tr('Take {0} into {1}?', [api.name, t.to.name]), message: FOLLOWS(), confirmLabel: tr('Accept') }))) return;
    act(() => wapi.post(`/apis/${api.id}/transfer/accept`, {}), tr('{0} is owned by {1} now', [api.name, t.to.name]));
  };
  return (
    <Callout kind="warning" icon="inbox" title={tr('{0} is handed over to {1}', [api.name, t.to.name])}>
      <div className="col gap-8">
        <span className="muted small">
          {tr('By {0}, {1} — its owners accept or decline it; until then it stays with {2}.', [t.requested_by?.name || t.requested_by?.email || tr('an administrator'), fmtDate(t.created_at), t.from?.name || tr('no team')])}
        </span>
        {t.message && <div className="md"><blockquote>{t.message}</blockquote></div>}
        {declining ? (
          <div className="col gap-8">
            <TextArea value={answer} onChange={setAnswer} rows={2} placeholder={tr('why (optional), for the team that asked')} aria-label={tr('answer')} />
            <div className="row gap-8">
              <button className="btn" onClick={() => setDeclining(false)}>
                {tr('Cancel')}
              </button>
              <button className="btn danger" onClick={() => act(() => wapi.post(`/apis/${api.id}/transfer/decline`, { message: answer }), tr('Declined: it stays where it is'))}>
                {tr('Decline')}
              </button>
            </div>
          </div>
        ) : (
          <div className="row gap-8 wrap">
            {t.can_decide && (
              <>
                <button className="btn primary sm" onClick={accept}>
                  {tr('Accept')}
                </button>
                <button className="btn sm" onClick={() => setDeclining(true)}>
                  {tr('Decline')}
                </button>
              </>
            )}
            {t.can_cancel && (
              <button className="btn sm" onClick={() => act(() => wapi.del(`/apis/${api.id}/transfer`), tr('The hand-over cancelled'))}>
                {tr('Cancel the hand-over')}
              </button>
            )}
          </div>
        )}
      </div>
    </Callout>
  );
}
