// My account: who the person is, and leaving this portal — the account with its last membership. What goes is
// listed first: the personal applications and their subscriptions (their keys revoked), the teams closed, taken
// over or left; the password asked again.
import React, { useEffect, useState } from 'react';
import { useRouter } from '../../shared/router.jsx';
import { Badge, Callout, Field, Input, Loader, Loading, errorMessage, useLoad, useToast } from '../../shared/ui.jsx';
import { api, usePortal } from '../context.jsx';
import { useI18n } from '../i18n.jsx';
import { PageHeader } from '../common.jsx';

function Leave() {
  const { t } = useI18n();
  const toast = useToast();
  const { signOut } = usePortal();
  const { navigate } = useRouter();
  const state = useLoad(() => api.get('/me/leave'), []);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (plan) => {
    setBusy(true);
    try {
      await api.post('/me/leave', { password });
      toast(plan.deletes_account ? t('account.deleted') : t('account.left'));
      await signOut().catch(() => {});
      navigate('/');
    } catch (e) {
      toast(errorMessage(e), 'error');
      setBusy(false);
    }
  };
  return (
    <Loader state={state}>
      {(plan) => (
        <div className="card pt-danger-zone">
          <div className="card-head">
            <h3>{plan.deletes_account ? t('account.delete.title') : t('account.leave.title')}</h3>
          </div>
          <div className="card-body col gap-12">
            {plan.console_member ? (
              <Callout kind="info">{t('account.console')}</Callout>
            ) : (
              <>
                <p className="muted small" style={{ margin: 0 }}>
                  {plan.deletes_account ? t('account.delete.what') : t(`account.kept.${plan.kept_for}`, { n: plan.other_portals })}
                </p>
                {plan.applications.length > 0 && (
                  <div>
                    <div className="label mb-8">{t('account.goes.apps', { n: plan.subscriptions })}</div>
                    <ul className="small" style={{ margin: 0 }}>
                      {plan.applications.map((a) => (
                        <li key={a.id}>
                          {a.name} <span className="muted">{t('account.goes.subs', { n: a.subscriptions })}</span> {a.paid && <Badge kind="warning">{t('account.goes.paid')}</Badge>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {plan.teams.closed.length > 0 && <p className="small" style={{ margin: 0 }}>{t('account.teams.closed', { teams: plan.teams.closed.map((x) => x.name).join(', ') })}</p>}
                {plan.teams.handed.map((x) => (
                  <p key={x.id} className="small" style={{ margin: 0 }}>
                    {t('account.teams.handed', { team: x.name, person: x.to.name || x.to.email })}
                  </p>
                ))}
                {plan.teams.left.length > 0 && <p className="small" style={{ margin: 0 }}>{t('account.teams.left', { teams: plan.teams.left.map((x) => x.name).join(', ') })}</p>}
                {plan.password ? (
                  <Field label={t('account.password')}>
                    <Input type="password" value={password} onChange={setPassword} autoComplete="current-password" aria-label={t('account.password')} />
                  </Field>
                ) : (
                  <p className="muted small" style={{ margin: 0 }}>
                    {t('account.fresh')}
                  </p>
                )}
                <div className="row">
                  <button className="btn danger" disabled={busy || (plan.password && !password)} onClick={() => go(plan)}>
                    {plan.deletes_account ? t('account.delete.action') : t('account.leave.action')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Loader>
  );
}

export function Account() {
  const { t } = useI18n();
  const { person, loading } = usePortal();
  const { navigate } = useRouter();
  useEffect(() => {
    if (!loading && !person) navigate(`/signin?next=${encodeURIComponent('/account')}`, { replace: true });
  }, [loading, person]);
  if (!person) return <Loading />;
  return (
    <div className="pt-container pt-section col gap-16">
      <PageHeader title={t('account.title')} subtitle={t('account.subtitle')} />
      <div className="card">
        <div className="card-body">
          <div className="bold">{person.name}</div>
          <div className="muted small">{person.email}</div>
        </div>
      </div>
      <Leave />
    </div>
  );
}
