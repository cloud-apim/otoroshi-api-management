import React, { useState } from 'react';
import { Badge, Callout, Empty, Field, Icon, Input, Loader, Modal, Select, Switch, errorMessage, useConfirm, useLoad, useToast } from '../../shared/ui.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../shared/lists.jsx';
import { api, usePortal } from '../context.jsx';
import { useI18n } from '../i18n.jsx';
import { PageHeader, RequireUser, SmallPager, SmallSearch } from '../common.jsx';

// a day, in the language of the portal
const day = (d, lang) => (d ? new Date(d).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// The teams of a person on the portal: its owners manage a team — invite, remove, choose the roles
// and who sees the secrets of its applications —, its members use its applications, and anyone leaves it.
// The invitations waiting for the person come first: they accept or decline them.
export function Teams() {
  return (
    <RequireUser>
      <TeamsView />
    </RequireUser>
  );
}

// a person invited by an owner: the address and the role offered
function Invite({ team, onDone }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('member');
  const submit = async (e) => {
    e.preventDefault();
    try {
      await api.post(`/teams/${team.id}/invitations`, { email, role, lang });
      setEmail('');
      toast(t('teams.invited'));
      onDone();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };
  return (
    <form className="row gap-6 wrap" onSubmit={submit}>
      <label className="sr-only" htmlFor={`invite-${team.id}`}>
        {t('teams.invite')}
      </label>
      <input id={`invite-${team.id}`} className="input grow" style={{ minWidth: 180 }} type="email" placeholder={t('teams.invite')} value={email} onChange={(e) => setEmail(e.target.value)} required />
      <Select value={role} onChange={setRole} options={[{ value: 'member', label: t('teams.role.member') }, { value: 'owner', label: t('teams.role.owner') }]} style={{ width: 140 }} aria-label={t('teams.role.offered')} />
      <button className="btn sm" type="submit">
        {t('teams.invite.submit')}
      </button>
    </form>
  );
}

// removing a member: the secrets they could see may be made anew — every call with the old ones stops
function RemoveMember({ team, member, onClose, onDone }) {
  const { t } = useI18n();
  const toast = useToast();
  const [rotate, setRotate] = useState(false);
  const [busy, setBusy] = useState(false);
  const sawSecrets = team.secrets !== 'owners' || member.role === 'owner';
  const remove = async () => {
    setBusy(true);
    try {
      const r = await api.del(`/teams/${team.id}/members/${member.id}${rotate ? '?rotate=true' : ''}`);
      toast(r.rotated ? t('teams.removed.rotated', { n: r.rotated }) : t('teams.removed'));
      if (r.failed?.length) toast(t('teams.rotate.failed', { ids: r.failed.map((f) => f.client_id).join(', ') }), 'error');
      onDone();
    } catch (e) {
      toast(errorMessage(e), 'error');
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('teams.remove.title', { name: member.name || member.email })}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn danger" onClick={remove} disabled={busy}>
            {t('teams.remove')}
          </button>
        </>
      }
    >
      <div className="col gap-12">
        <p className="muted">{t('teams.remove.what')}</p>
        {sawSecrets && (
          <>
            <Switch checked={rotate} onChange={setRotate} label={t('teams.rotate')} />
            <div className="faint small">{t('teams.rotate.what')}</div>
          </>
        )}
      </div>
    </Modal>
  );
}

function TeamCard({ team, onChange }) {
  const { t, lang } = useI18n();
  const { user } = usePortal();
  const toast = useToast();
  const confirm = useConfirm();
  const [removing, setRemoving] = useState(null);
  const members = useLocalPaging(team.members, { local: true, size: 10, text: (m) => `${m.name || ''} ${m.email} ${t(`teams.role.${m.role}`)}` });
  const invitations = useLocalPaging(team.invitations || [], { local: true, size: 10, text: (i) => `${i.email} ${t(`teams.role.${i.role}`)}` });
  const manages = team.can_manage && !team.personal;
  const act = async (fn, said) => {
    try {
      await fn();
      if (said) toast(said);
      onChange();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const leave = async () => {
    const last = team.members.length === 1;
    if (!(await confirm({ title: t('teams.leave'), message: last ? t('teams.leave.last', { name: team.name }) : t('teams.leave.confirm', { name: team.name }), danger: true, confirmLabel: t('teams.leave') }))) return;
    await act(() => api.del(`/teams/${team.id}/members/${user.id}`), last ? t('teams.left.closed') : t('teams.left'));
  };
  return (
    <div className="card">
      <div className="card-head">
        <h3 className="grow ellipsis">{team.name}</h3>
        {team.personal ? <Badge kind="accent">{t('teams.personal')}</Badge> : team.my_role && <Badge>{t(`teams.role.${team.my_role}`)}</Badge>}
      </div>
      <div className="card-body col gap-16">
        <div>
          <div className="label mb-8">{t('teams.members')}</div>
          <div className="col gap-6">
            <SmallSearch paging={members} count={(team.members || []).length} placeholder={t('teams.members.search')} />
            {members.items.map((m) => (
              <div key={m.id} className="row gap-6 small">
                <span className="pt-avatar sm" aria-hidden="true">
                  {(m.name || m.email).slice(0, 2).toUpperCase()}
                </span>
                <span className="grow ellipsis">
                  {m.name} <span className="faint">{m.email}</span>
                </span>
                {manages ? (
                  <Select
                    value={m.role}
                    onChange={(v) => act(() => api.put(`/teams/${team.id}/members/${m.id}`, { role: v }), t('teams.role.changed'))}
                    options={[{ value: 'member', label: t('teams.role.member') }, { value: 'owner', label: t('teams.role.owner') }]}
                    style={{ width: 130 }}
                    aria-label={t('teams.role.of', { email: m.email })}
                  />
                ) : (
                  !team.personal && <span className="faint">{t(`teams.role.${m.role}`)}</span>
                )}
                {manages &&
                  (m.id !== user.id ? (
                    <button className="btn ghost xs icon" aria-label={t('teams.remove.of', { email: m.email })} onClick={() => setRemoving(m)}>
                      <Icon name="trash" size={14} />
                    </button>
                  ) : (
                    <span className="pt-team-slot" aria-hidden="true" />
                  ))}
              </div>
            ))}
            {members.q && !members.items.length && <div className="muted small">{t('teams.members.nomatch')}</div>}
            <SmallPager paging={members} />
          </div>
        </div>
        {team.personal ? (
          <div className="faint tiny">{t('teams.personal.hint')}</div>
        ) : (
          <>
            {manages ? (
              <Field label={t('teams.secrets')} hint={t('teams.secrets.hint')}>
                <Select
                  value={team.secrets || 'members'}
                  onChange={(v) => act(() => api.put(`/teams/${team.id}`, { secrets: v }), t('teams.secrets.saved'))}
                  options={[{ value: 'members', label: t('teams.secrets.members') }, { value: 'owners', label: t('teams.secrets.owners') }]}
                  aria-label={t('teams.secrets')}
                />
              </Field>
            ) : (
              !team.sees_secrets && <div className="muted small">{t('teams.secrets.hidden')}</div>
            )}
            {manages && (
              <div className="col gap-6">
                <Invite team={team} onDone={onChange} />
                {(team.invitations || []).length > 0 && (
                  <div className="col gap-6">
                    <div className="label">{t('teams.invitations.waiting')}</div>
                    <SmallSearch paging={invitations} count={team.invitations.length} placeholder={t('teams.invitations.search')} />
                    {invitations.items.map((i) => (
                      <div key={i.id} className="row gap-6 small">
                        <span className="grow col" style={{ minWidth: 0 }}>
                          <span className="ellipsis">{i.email}</span>
                          <span className="faint tiny">{t('teams.invitation.until', { role: t(`teams.role.${i.role}`), date: day(i.expires_at, lang) })}</span>
                        </span>
                        <button className="btn ghost xs" onClick={() => act(() => api.del(`/teams/${team.id}/invitations/${i.id}`), t('teams.invitation.cancelled'))}>
                          {t('teams.invitation.cancel')}
                        </button>
                      </div>
                    ))}
                    <SmallPager paging={invitations} />
                  </div>
                )}
              </div>
            )}
            <div>
              <button className="btn ghost sm" onClick={leave}>
                <Icon name="logout" size={14} /> {t('teams.leave')}
              </button>
            </div>
          </>
        )}
      </div>
      {removing && (
        <RemoveMember
          team={team}
          member={removing}
          onClose={() => setRemoving(null)}
          onDone={() => {
            setRemoving(null);
            onChange();
          }}
        />
      )}
    </div>
  );
}

// the invitations waiting for the person signed in: accepted, the team is theirs; declined, its owners are told
function Invitations({ state, onChange }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const list = state.data || [];
  const page = useLocalPaging(list, { local: true, size: 10, text: (i) => `${i.team_name} ${i.invited_by_name || ''} ${i.invited_by_email || ''}` });
  if (!list.length) return null;
  const decide = async (i, accept) => {
    try {
      await api.post(`/teams/invitations/${i.id}/${accept ? 'accept' : 'decline'}`);
      toast(accept ? t('teams.joined', { name: i.team_name }) : t('teams.declined'));
      onChange();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <div className="card mb-16 pt-invitations">
      <div className="card-head">
        <Icon name="inbox" />
        <h3 className="grow">{t('teams.invitations')}</h3>
      </div>
      <div className="card-body col gap-8">
        <SmallSearch paging={page} count={list.length} placeholder={t('teams.invitations.search')} />
        {page.items.map((i) => (
          <div key={i.id} className="row gap-12 wrap">
            <div className="grow col">
              <span className="bold">{i.team_name}</span>
              <span className="muted small">{t('teams.invitation.from', { name: i.invited_by_name || i.invited_by_email || '—', role: t(`teams.role.${i.role}`), n: i.members_count, date: day(i.expires_at, lang) })}</span>
            </div>
            <button className="btn sm" onClick={() => decide(i, false)}>
              {t('teams.invitation.decline')}
            </button>
            <button className="btn primary sm" onClick={() => decide(i, true)}>
              {t('teams.invitation.accept')}
            </button>
          </div>
        ))}
        <SmallPager paging={page} />
      </div>
    </div>
  );
}

function TeamsView() {
  const { t } = useI18n();
  const state = useLoad(() => api.get('/teams'), []);
  const invitations = useLoad(() => api.get('/teams/invitations'), []);
  const page = useLocalPaging(state.data, { size: 25, text: (x) => `${x.name} ${x.personal ? t('teams.personal') : ''} ${(x.members || []).map((m) => `${m.name || ''} ${m.email}`).join(' ')}` });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState(null);
  const reload = () => {
    state.reload();
    invitations.reload();
  };
  const create = async (e) => {
    e.preventDefault();
    try {
      await api.post('/teams', { name });
      setCreating(false);
      setName('');
      state.reload();
    } catch (err) {
      setError(err);
    }
  };
  return (
    <div className="pt-container pt-section">
      <PageHeader
        title={t('teams.title')}
        subtitle={t('teams.subtitle')}
        actions={
          <button className="btn primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            {t('teams.new')}
          </button>
        }
      />
      <Invitations state={invitations} onChange={reload} />
      <ListToolbar paging={page} placeholder={t('teams.search')} onReload={reload} loading={state.loading} />
      <Loader state={state}>
        {() =>
          page.items.length ? (
            <>
              <div className="pt-grid">
                {page.items.map((team) => (
                  <TeamCard key={team.id} team={team} onChange={reload} />
                ))}
              </div>
              <div className="mt-16">
                <Pager paging={page} total={page.total} />
              </div>
            </>
          ) : (
            <div className="card">
              <Empty title={page.q ? t('teams.nomatch') : t('teams.empty')} icon={page.q ? 'search' : 'users'} />
            </div>
          )
        }
      </Loader>
      {creating && (
        <Modal
          title={t('teams.new')}
          onClose={() => setCreating(false)}
          footer={
            <>
              <button className="btn" onClick={() => setCreating(false)}>
                {t('common.cancel')}
              </button>
              <button className="btn primary" type="submit" form="new-team" disabled={!name.trim()}>
                {t('teams.create')}
              </button>
            </>
          }
        >
          <form id="new-team" className="col gap-16" onSubmit={create}>
            <Field label={t('teams.name')}>
              <Input value={name} onChange={setName} autoFocus aria-label={t('teams.name')} />
            </Field>
            {error && <Callout kind="negative">{errorMessage(error)}</Callout>}
          </form>
        </Modal>
      )}
    </div>
  );
}
