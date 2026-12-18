// An external validator decides on a request — a subscription, or a person who asks to join the portal —, by the
// signed link of their email, no account: the request, who asks, their answers; accept or reject, with a message.
// The link serves once, until it expires.
import React, { useState } from 'react';
import { Callout, Field, Loader, TextArea, errorMessage, useLoad } from '../../shared/ui.jsx';
import { api } from '../context.jsx';
import { useI18n } from '../i18n.jsx';
import { PageHeader } from '../common.jsx';
import { fmtDate } from '../../shared/lib.js';

export function Validate({ token }) {
  const { t } = useI18n();
  const state = useLoad(() => api.get(`/validations/${encodeURIComponent(token)}`), [token]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [error, setError] = useState(null);
  const decide = async (accept) => {
    setBusy(true);
    setError(null);
    try {
      setDone({ accept, ...(await api.post(`/validations/${encodeURIComponent(token)}`, { decision: accept ? 'accept' : 'reject', message })) });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <div className="pt-container pt-section col gap-16" style={{ maxWidth: 760 }}>
      <PageHeader title={t('validate.title')} subtitle={t(state.data?.kind === 'membership' ? 'validate.subtitle.membership' : 'validate.subtitle')} />
      {done ? (
        <Callout kind={done.accept ? 'positive' : 'info'}>
          {done.accept ? (done.decided === false ? t('validate.done.waiting', { n: done.waiting_for }) : t('validate.done.accepted')) : t(state.data?.kind === 'membership' ? 'validate.done.rejected.membership' : 'validate.done.rejected')}
        </Callout>
      ) : state.error ? (
        <Callout kind="info">{t('validate.gone')}</Callout>
      ) : (
        <Loader state={state}>
          {(r) => (
            <div className="card">
              <div className="card-body col gap-12">
                {r.kind === 'membership' ? (
                  <>
                    <dl className="pt-plan-facts">
                      <div>
                        <dt>{t('validate.person')}</dt>
                        <dd>
                          {r.person.name} <span className="muted">{r.person.email}</span>
                        </dd>
                      </div>
                      <div>
                        <dt>{t('validate.via')}</dt>
                        <dd>{t(r.via === 'oidc' ? 'validate.via.oidc' : 'validate.via.portal')}</dd>
                      </div>
                      <div>
                        <dt>{t('validate.asked')}</dt>
                        <dd>{fmtDate(r.requested_at)}</dd>
                      </div>
                    </dl>
                    {r.motivation && (
                      <div>
                        <div className="small bold">{t('validate.motivation')}</div>
                        <p className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                          {r.motivation}
                        </p>
                      </div>
                    )}
                  </>
                ) : (
                <dl className="pt-plan-facts">
                  <div>
                    <dt>{t('validate.api')}</dt>
                    <dd>{r.api}</dd>
                  </div>
                  <div>
                    <dt>{t('validate.plan')}</dt>
                    <dd>{r.plan}</dd>
                  </div>
                  <div>
                    <dt>{t('validate.application')}</dt>
                    <dd>
                      {r.application} <span className="muted">— {r.team}</span>
                    </dd>
                  </div>
                  {r.requester && (
                    <div>
                      <dt>{t('validate.requester')}</dt>
                      <dd>
                        {r.requester.name} <span className="muted">{r.requester.email}</span>
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>{t('validate.asked')}</dt>
                    <dd>{fmtDate(r.requested_at)}</dd>
                  </div>
                </dl>
                )}
                {r.usage && (
                  <div>
                    <div className="small bold">{t('validate.usage')}</div>
                    <p className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                      {r.usage}
                    </p>
                  </div>
                )}
                {r.answers.length > 0 && (
                  <dl className="pt-plan-facts">
                    {r.answers.map((a) => (
                      <div key={a.label}>
                        <dt>{a.label}</dt>
                        <dd>{typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <p className="muted small" style={{ margin: 0 }}>
                  {t(r.step.mode === 'all' && r.step.validators > 1 ? 'validate.mode.all' : 'validate.mode.any', { n: r.step.validators, index: r.step.index, of: r.step.of })}{' '}
                  {t('validate.expires', { date: fmtDate(r.expires_at) })}
                </p>
                <Field label={t('validate.message')}>
                  <TextArea value={message} onChange={setMessage} rows={3} aria-label={t('validate.message')} />
                </Field>
                {error && <Callout kind="negative">{error}</Callout>}
                <div className="row gap-8">
                  <button className="btn primary" disabled={busy} onClick={() => decide(true)}>
                    {t('validate.accept')}
                  </button>
                  <button className="btn danger" disabled={busy} onClick={() => decide(false)}>
                    {t('validate.reject')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </Loader>
      )}
    </div>
  );
}

// where a request validated in steps stands, for the one who asks: the step it waits at, by its name — a request to
// join a portal (kind membership) is reviewed by its administrators
export function StepsState({ process, kind = 'subscription' }) {
  const { t } = useI18n();
  if (!process?.steps?.length) return null;
  const name = (s) => s.name || t(s.kind === 'review' && kind === 'membership' ? 'steps.kind.review.membership' : `steps.kind.${s.kind}`);
  const current = process.steps[process.at];
  return (
    <div className="muted small col gap-4">
      <div>{current?.status === 'failed' ? t(kind === 'membership' ? 'steps.failed.membership' : 'steps.failed', { step: name(current) }) : t('steps.waiting', { step: name(current), index: process.at + 1, of: process.steps.length })}</div>
      <ol style={{ margin: 0, paddingLeft: 18 }}>
        {process.steps.map((s, i) => (
          <li key={i}>
            {name(s)} — {t(`steps.status.${s.status}`)}
          </li>
        ))}
      </ol>
      {process.expires_at && <div className="faint">{t('steps.expires', { date: fmtDate(process.expires_at) })}</div>}
    </div>
  );
}
