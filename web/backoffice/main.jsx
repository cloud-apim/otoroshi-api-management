// the language first: every module reads its texts in it
import './boot-i18n.js';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/theme.css';
import './backoffice.css';
import { initTheme } from '../shared/lib.js';
import { RouterProvider, Switch, useRouter } from '../shared/router.jsx';
import { ConfirmProvider, Loading, ToastProvider, errorMessage, Field, Input } from '../shared/ui.jsx';
import { ThemeSwitch } from '../shared/theme-switch.jsx';
import { api, SessionCtx } from './context.jsx';
import { DOCS_URL, PRODUCT_NAME, PRODUCT_URL } from '../shared/links.js';
import { Layout } from './layout.jsx';
import { Home } from './pages/Home.jsx';
import { ApisPage } from './pages/Apis.jsx';
import { ApiPage } from './pages/api/ApiPage.jsx';
import { ApplicationsPage, ApplicationPage } from './pages/Applications.jsx';
import { ObservabilityPage } from './pages/Observability.jsx';
import { ReportsPage } from './pages/Reports.jsx';
import { AuditPage } from './pages/Audit.jsx';
import { NotificationsPage } from './pages/Notifications.jsx';
import { CatalogPage, TeamPage, WorkspaceSettingsPage } from './pages/WorkspaceSettings.jsx';
import { WebhookPage } from './pages/Webhooks.jsx';
import { PortalPage } from './pages/Portal.jsx';
import { GatewayPage } from './pages/Gateway.jsx';
import { AuditExporterPage, GlobalSettingsPage } from './pages/GlobalSettings.jsx';
import { SubscriptionsPage } from './pages/Subscriptions.jsx';
import { ConversationPage, MessagesPage } from './pages/Messages.jsx';
import { PolicyGroupsPage, PolicyGroupPage } from './pages/PolicyGroups.jsx';
import { DictionariesPage, DictionaryPage } from './pages/Dictionaries.jsx';
import { SharedResourcesPage, SharedResourcePage } from './pages/SharedResources.jsx';
import { language, tr, Tr } from '../shared/i18n.jsx';
import brandIcon from '../shared/brand/icon.png';

initTheme();

const LAST_WS = 'apim.workspace';

// an address that moved, kept working
function Redirect({ to }) {
  const { navigate } = useRouter();
  useEffect(() => {
    navigate(to, { replace: true });
  }, [to]);
  return <Loading />;
}

// a consumer signed in to the console: its place is the developer portal of its workspaces
function PortalsOnly({ user, portals, onSignedOut }) {
  return (
    <div className="login">
      <div className="login-theme">
        <ThemeSwitch />
      </div>
      <div className="card" style={{ maxWidth: 460 }}>
        <div className="card-body col gap-16">
          <div className="brand" style={{ padding: 0 }}>
            <img className="brand-mark" src={brandIcon} alt="" />
            <div>
              <div className="brand-name">{tr('API Management')}</div>
              <div className="brand-sub">{tr('for Otoroshi')}</div>
            </div>
          </div>
          <h2 style={{ margin: 0 }}>{tr('Your place is the developer portal')}</h2>
          <p className="muted small" style={{ margin: 0 }}>
            <Tr text={'The console is for the administrators and the producers of a workspace. {0}, you use the APIs of {1} from{2} developer portal: your applications, your keys, your consumption.'} args={[user.name || user.email, portals.length > 1 ? tr('these workspaces') : tr('this workspace'), portals.length > 1 ? tr(' their') : tr(' its')]} />
          </p>
          <div className="col gap-6">
            {portals.map((w) => (
              <a key={w.id} className="btn primary" href={w.portal_url}>
                <Tr text={'{0} — developer portal'} args={[w.name]} />
              </a>
            ))}
          </div>
          <button
            className="btn ghost"
            onClick={async () => {
              await api.post('/auth/logout').catch(() => {});
              onSignedOut();
            }}
          >
            {tr('Sign out')}
          </button>
        </div>
      </div>
    </div>
  );
}

// what a sign-in answers, said: slowed down after failures (D-45), wrong credentials
function signinError(err) {
  if (err?.status === 429) return tr('Too many failed attempts: try again in {0} seconds.', [err.details?.retry_after ?? '…']);
  if (err?.status === 401) return tr('Wrong email or password.');
  return errorMessage(err);
}

// the card of the sign-in pages of the console: its brand, a title, what goes in it
function LoginCard({ title, onSubmit, children }) {
  return (
    <div className="login">
      <div className="login-theme">
        <ThemeSwitch />
      </div>
      <form className="card" onSubmit={onSubmit || ((e) => e.preventDefault())}>
        <div className="card-body col gap-16">
          <div className="brand" style={{ padding: 0 }}>
            <img className="brand-mark" src={brandIcon} alt="" />
            <div>
              <div className="brand-name">{tr('API Management')}</div>
              <div className="brand-sub">{tr('for Otoroshi')}</div>
            </div>
          </div>
          <h1>{title}</h1>
          {children}
        </div>
      </form>
    </div>
  );
}

// a forgotten password: a link sent to the address, the same answer whether it has an account or not
function ForgotPassword({ initial, onBack }) {
  const [email, setEmail] = useState(initial || '');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/password/forgot', { email, lang: language() });
      setSent(true);
    } catch (err) {
      setError(signinError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <LoginCard title={tr('Reset your password')} onSubmit={submit}>
      {sent ? (
        <div className="callout info">{tr('If an account exists for {0}, a link to reset its password was sent to it. It works once, for 30 minutes.', [email])}</div>
      ) : (
        <>
          <p className="muted small" style={{ margin: 0 }}>{tr('Give the email of your account: we send it a link to choose a new password.')}</p>
          <Field label={tr('Email')}>
            <Input type="email" autoComplete="username" value={email} onChange={setEmail} autoFocus required />
          </Field>
          <button className="btn primary" disabled={busy} type="submit">
            {busy ? tr('Sending…') : tr('Send the link')}
          </button>
        </>
      )}
      {error && <div className="callout negative">{error}</div>}
      <button type="button" className="btn ghost" onClick={onBack}>
        {tr('Back to the sign-in')}
      </button>
    </LoginCard>
  );
}

// the link of a password reset, opened: a new password, every other session ended
function ResetPassword() {
  const { navigate } = useRouter();
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token'));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState(token ? null : tr('This link is not valid any more: it was used, or it expired.'));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // the token is not left in the history
    if (token) window.history.replaceState({}, '', '/backoffice/reset-password');
  }, [token]);
  const submit = async (e) => {
    e.preventDefault();
    if (password !== confirm) return setError(tr('The two passwords differ.'));
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/password/reset', { token, password });
      setDone(true);
    } catch (err) {
      setError(err?.status === 404 ? tr('This link is not valid any more: it was used, or it expired.') : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const toSignIn = () => navigate('/', { replace: true });
  if (done)
    return (
      <LoginCard title={tr('Choose a new password')}>
        <div className="callout positive">{tr('Your password is changed: sign in with it.')}</div>
        <button type="button" className="btn primary" onClick={toSignIn}>
          {tr('Sign in')}
        </button>
      </LoginCard>
    );
  return (
    <LoginCard title={tr('Choose a new password')} onSubmit={submit}>
      {token && (
        <>
          <p className="muted small" style={{ margin: 0 }}>{tr('You will be signed out everywhere else.')}</p>
          <Field label={tr('New password')} hint={tr('At least 8 characters')}>
            <Input type="password" autoComplete="new-password" value={password} onChange={setPassword} minLength={8} autoFocus required />
          </Field>
          <Field label={tr('New password, again')}>
            <Input type="password" autoComplete="new-password" value={confirm} onChange={setConfirm} minLength={8} required />
          </Field>
          <button className="btn primary" disabled={busy} type="submit">
            {busy ? tr('Saving…') : tr('Set the password')}
          </button>
        </>
      )}
      {error && <div className="callout negative">{error}</div>}
      <button type="button" className="btn ghost" onClick={toSignIn}>
        {tr('Back to the sign-in')}
      </button>
    </LoginCard>
  );
}

function Login({ onLogged }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(() => new URLSearchParams(window.location.search).get('error'));
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [auth, setAuth] = useState({ local: true, oidc: null, mode: 'local' });
  useEffect(() => {
    api.get('/auth/config').then(setAuth).catch(() => {});
  }, []);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/login', { email, password });
      onLogged();
    } catch (err) {
      setError(signinError(err));
    } finally {
      setBusy(false);
    }
  };
  if (forgot) return <ForgotPassword initial={email} onBack={() => setForgot(false)} />;
  return (
    <div className="login">
      <div className="login-theme">
        <ThemeSwitch />
      </div>
      <form className="card" onSubmit={submit}>
        <div className="card-body col gap-16">
          <div className="brand" style={{ padding: 0 }}>
            <img className="brand-mark" src={brandIcon} alt="" />
            <div>
              <div className="brand-name">{tr('API Management')}</div>
              <div className="brand-sub">{tr('for Otoroshi')}</div>
            </div>
          </div>
          <h1>{tr('Sign in to the console')}</h1>
          {auth.mode === 'otoroshi' && (
            <div className="callout warning">{tr('Authentication is delegated to Otoroshi: open the console through the gateway route that protects it.')}</div>
          )}
          {auth.oidc && (
            <a className="btn primary" href="/backoffice/api/auth/oidc/login">
              <Tr text={'Continue with {0}'} args={[auth.oidc.label]} />
            </a>
          )}
          {auth.oidc && auth.local && <div className="center faint small">{tr('or with a local account')}</div>}
          {auth.local && (
          <>
          <Field label={tr('Email')}>
            <Input type="email" autoComplete="username" value={email} onChange={setEmail} autoFocus required />
          </Field>
          <Field label={tr('Password')}>
            <Input type="password" autoComplete="current-password" value={password} onChange={setPassword} required />
          </Field>
          <div className="small">
            <button type="button" className="plain-button link" style={{ width: 'auto' }} onClick={() => setForgot(true)}>
              {tr('Forgot your password?')}
            </button>
          </div>
          <button className={`btn ${auth.oidc ? '' : 'primary'}`} disabled={busy} type="submit">
            {busy ? tr('Signing in…') : tr('Sign in')}
          </button>
          </>
          )}
          {error && <div className="callout negative">{error}</div>}
          <p className="faint small">{tr('Bootstrap administrators are declared by environment variable (APIM_BOOTSTRAP_ADMINS) and keep a local entry that depends on nothing.')}</p>
          <div className="row small login-links">
            <a className="link" href={PRODUCT_URL} target="_blank" rel="noopener noreferrer">
              {PRODUCT_NAME}
            </a>
            <span className="spacer" />
            <a className="link" href={DOCS_URL} target="_blank" rel="noopener noreferrer">
              {tr('Documentation')}
            </a>
          </div>
        </div>
      </form>
    </div>
  );
}

function App() {
  const [me, setMe] = useState(undefined);
  const { path, navigate } = useRouter();
  const load = () =>
    api
      .get('/me')
      .then(setMe)
      .catch(() => setMe(null));
  useEffect(() => {
    load();
  }, []);
  // the link of a password reset, whoever is signed in
  if (path === '/reset-password') return <ResetPassword />;
  if (me === undefined) return <Loading />;
  if (me === null) return <Login onLogged={load} />;

  // the workspace is a session selector in the console, carried by the url; the console is for
  // the administrators and producers of a workspace — a consumer's place is the portal
  const m = /^\/ws\/([^/]+)/.exec(path);
  const wsSlug = m?.[1];
  // a viewer reads the dashboards and the reports of a workspace in the console
  const workspaces = (me.workspaces || []).filter((w) => ['admin', 'producer', 'viewer'].includes(w.role));
  const portals = (me.workspaces || []).filter((w) => !['admin', 'producer', 'viewer'].includes(w.role));
  if (!me.user.is_admin && !workspaces.length && portals.length) return <PortalsOnly user={me.user} portals={portals} onSignedOut={load} />;
  if (!wsSlug && (path === '/' || path === '')) {
    let last = null;
    try {
      last = localStorage.getItem(LAST_WS);
    } catch (e) {}
    const target = workspaces.find((w) => w.slug === last) || workspaces[0];
    if (target) {
      setTimeout(() => navigate(`/ws/${target.slug}`, { replace: true }));
      return <Loading />;
    }
  }
  // installation-level pages (gateway, global settings) keep the last workspace as context
  let lastWs = null;
  try {
    lastWs = localStorage.getItem(LAST_WS);
  } catch (e) {}
  const workspace = workspaces.find((w) => w.slug === wsSlug) || (!wsSlug ? workspaces.find((w) => w.slug === lastWs) || workspaces[0] : null) || null;
  if (workspace && wsSlug) {
    try {
      localStorage.setItem(LAST_WS, workspace.slug);
    } catch (e) {}
  }
  const session = { me, user: me.user, workspaces, workspace, reload: load };
  return (
    <SessionCtx.Provider value={session}>
      <Layout>
        <Switch
          routes={[
            ['/ws/:ws', (p) => (workspaces.find((w) => w.slug === p.ws)?.role === 'viewer' ? <Redirect to={`/ws/${p.ws}/observability`} /> : <Home />)],
            ['/ws/:ws/reports', () => <ReportsPage />],
            ['/ws/:ws/apis', () => <ApisPage />],
            ['/ws/:ws/apis/:api', (p) => <ApiPage id={p.api} tab="overview" />],
            ['/ws/:ws/apis/:api/:tab', (p) => <ApiPage id={p.api} tab={p.tab} />],
            ['/ws/:ws/apis/:api/announcements/:item', (p) => <ApiPage id={p.api} tab="announcements" item={p.item} />],
            ['/ws/:ws/apis/:api/deployment/snapshots/:item', (p) => <ApiPage id={p.api} tab="deployment" item={p.item} />],
            ['/ws/:ws/policy-groups', () => <PolicyGroupsPage />],
            ['/ws/:ws/policy-groups/:pg', (p) => <PolicyGroupPage id={p.pg} />],
            ['/ws/:ws/shared-resources', () => <SharedResourcesPage />],
            ['/ws/:ws/shared-resources/:res', (p) => <SharedResourcePage id={p.res} />],
            ['/ws/:ws/dictionaries', () => <DictionariesPage />],
            ['/ws/:ws/dictionaries/:d', (p) => <DictionaryPage id={p.d} />],
            ['/ws/:ws/applications', () => <ApplicationsPage />],
            ['/ws/:ws/applications/:app', (p) => <ApplicationPage id={p.app} />],
            ['/ws/:ws/subscriptions', () => <SubscriptionsPage />],
            ['/ws/:ws/messages', () => <MessagesPage />],
            ['/ws/:ws/messages/:conversation', (p) => <ConversationPage id={p.conversation} />],
            ['/ws/:ws/observability', () => <ObservabilityPage />],
            ['/ws/:ws/audit', () => <AuditPage />],
            ['/ws/:ws/notifications', () => <NotificationsPage />],
            ['/ws/:ws/portal', () => <PortalPage section="overview" />],
            ['/ws/:ws/portal/:section', (p) => <PortalPage section={p.section} />],
            ['/ws/:ws/portal/versions/:item', (p) => <PortalPage section="versions" item={p.item} />],
            ['/ws/:ws/portal/teams/:team', (p) => <TeamPage id={p.team} face="portal" />],
            ['/ws/:ws/settings', () => <WorkspaceSettingsPage tab="general" />],
            ['/ws/:ws/settings/portal', (p) => <Redirect to={`/ws/${p.ws}/portal/settings`} />],
            ['/ws/:ws/settings/webhooks/:hook', (p) => <WebhookPage id={p.hook} />],
            ['/ws/:ws/settings/teams/:team', (p) => <TeamPage id={p.team} />],
            ['/ws/:ws/settings/catalogs/:cat', (p) => <CatalogPage id={p.cat} />],
            ['/ws/:ws/settings/:tab', (p) => <WorkspaceSettingsPage tab={p.tab} />],
            ['/gateway', () => <GatewayPage tab="status" />],
            ['/gateway/:tab', (p) => <GatewayPage tab={p.tab} />],
            ['/settings', () => <GlobalSettingsPage tab="workspaces" />],
            ['/settings/users', () => <Redirect to="/settings/accounts" />],
            ['/settings/:tab', (p) => <GlobalSettingsPage tab={p.tab} />],
            ['/settings/audit/exporters/:id', (p) => <AuditExporterPage id={p.id} />],
          ]}
          fallback={
            <div className="page">
              <div className="empty">
                <h3>{workspaces.length ? tr('Page not found') : tr('You are not a member of any workspace')}</h3>
              </div>
            </div>
          }
        />
      </Layout>
    </SessionCtx.Provider>
  );
}

createRoot(document.getElementById('root')).render(
  <RouterProvider base="/backoffice">
    <ToastProvider>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </ToastProvider>
  </RouterProvider>
);
