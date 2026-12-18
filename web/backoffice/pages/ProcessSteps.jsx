// Where a request validated in steps stands, for those who decide — the producers of a subscription, the
// administrators of a request to join (kind="membership") —: each step — who it asks, what it said, by whom, when —,
// the one it waits at, a step that failed and why. A step that waits for a validator or a system is run again from
// here; the buttons below decide it in its place.
import React from 'react';
import { Badge, Icon } from '../../shared/ui.jsx';
import { fmtDate, fmtRelative } from '../../shared/lib.js';
import { tr } from '../../shared/i18n.jsx';

const KIND = { review: () => tr('the team of the API'), email: () => tr('an external validator'), http: () => tr('a third-party system') };
export const stepName = (s, kind = 'subscription') => s.name || (s.kind === 'review' && kind === 'membership' ? tr('the administrators of the portal') : KIND[s.kind]?.()) || s.kind;
const BADGE = { accepted: 'positive', rejected: 'negative', failed: 'negative', waiting: 'warning', calling: 'warning', queued: 'neutral' };
const said = (st) =>
  ({ accepted: tr('accepted'), rejected: tr('rejected'), failed: tr('failed'), waiting: tr('waiting'), calling: tr('calling'), queued: tr('to come') })[st.status] || st.status;

export function ProcessSteps({ sub, busy, onRetry, kind = 'subscription' }) {
  const p = sub.process;
  if (!p) return null;
  const current = p.steps[p.at];
  const state = p.states[p.at] || {};
  return (
    <div className="col gap-6">
      <div className="label">{tr('Its validation, in steps')}</div>
      <ol className="small col gap-6" style={{ margin: 0, paddingLeft: 18 }}>
        {p.steps.map((s, i) => {
          const st = p.states[i] || {};
          return (
            <li key={s.id}>
              <span className="bold">{stepName(s, kind)}</span>{' '}
              <span className="faint">
                {s.kind === 'email' ? `— ${(s.emails || []).join(', ')} (${s.mode === 'all' ? tr('all of them') : tr('one of them')})` : s.kind === 'http' ? `— ${tr('over HTTP')}` : ''}
              </span>{' '}
              {(sub.status === 'pending' || st.status !== 'queued') && <Badge kind={BADGE[st.status] || 'neutral'}>{said(st)}</Badge>}
              {st.by && (
                <span className="faint">
                  {' '}
                  {st.instead ? tr('by {0}, in its place', [st.by]) : tr('by {0}', [st.by])} · {fmtRelative(st.decided_at)}
                </span>
              )}
              {st.message && <div className="muted">{st.message}</div>}
              {st.votes && Object.keys(st.votes).length > 0 && <div className="faint">{tr('accepted by {0}', [Object.keys(st.votes).join(', ')])}</div>}
              {st.error && (
                <div style={{ color: 'var(--negative-text)' }}>
                  <Icon name="alert" size={12} /> {st.error}
                  {st.status === 'calling' && st.next_at && <span className="faint"> — {tr('tried {0} time(s), again {1}', [st.attempts || 0, fmtRelative(st.next_at)])}</span>}
                </div>
              )}
              {i === p.at && sub.status === 'pending' && st.deadline_at && <div className="faint">{tr('until {0}', [fmtDate(st.deadline_at)])}</div>}
            </li>
          );
        })}
      </ol>
      {sub.status === 'pending' && p.expires_at && <div className="faint small">{tr('The request expires on {0} if it is not decided.', [fmtDate(p.expires_at)])}</div>}
      {/* started over: what it was decided on changed — what the steps said before is kept */}
      {p.history?.length > 0 && <div className="faint small">{tr('The review started over at its first step on {0}: {1}.', [fmtDate(p.history.at(-1).at), tr(p.history.at(-1).reason)])}</div>}
      {sub.status === 'pending' && current.kind !== 'review' && (
        <div className="row gap-8 wrap">
          <button className="btn sm" disabled={busy} onClick={onRetry}>
            <Icon name="refresh" size={13} /> {current.kind === 'email' ? tr('Send the links again') : tr('Call it again')}
          </button>
          <span className="faint small">{tr('or decide in its place, below')}</span>
        </div>
      )}
      {sub.status === 'pending' && state.status === 'failed' && <div className="faint small">{kind === 'membership' ? tr('The administrators were told.') : tr('The team of the API was told.')}</div>}
    </div>
  );
}
