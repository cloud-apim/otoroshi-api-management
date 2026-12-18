import React, { useEffect, useRef, useState } from 'react';
import { Link, useRouter } from '../shared/router.jsx';
import { dashboardsPath, reportPath } from './insights.jsx';
import { Dropdown, Icon, MenuItem, Modal } from '../shared/ui.jsx';
import { ThemeSwitch } from '../shared/theme-switch.jsx';
import { fmtRelative } from '../shared/lib.js';
import { api, useSession, wsApi } from './context.jsx';
import { chooseLanguage, language, LANGUAGES, tr, Tr } from '../shared/i18n.jsx';
import { DOCS_URL, PRODUCT_NAME, PRODUCT_URL } from '../shared/links.js';
import brandIcon from '../shared/brand/icon.png';

function NavLink({ to, icon, children, exact = false, count, countTitle, also = [] }) {
  const { path } = useRouter();
  const on = exact ? path === to : [to, ...also].some((t) => path === t || path.startsWith(t + '/'));
  return (
    <Link to={to} className={`navlink ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined}>
      <Icon name={icon} />
      <span>{children}</span>
      {count ? (
        <span className="count" title={countTitle}>
          {count}
        </span>
      ) : null}
    </Link>
  );
}

// ⌘K: finds workspaces, pages, and objects (apis, plans, applications, subscriptions, credentials)
// — for a viewer: its pages, its workspaces, and the apis, plans, applications and teams by name,
// each leading to its dashboards or its report
function SearchPalette({ onClose }) {
  const { workspace, workspaces, user } = useSession();
  const viewer = workspace?.role === 'viewer' && !user.is_admin;
  const { navigate } = useRouter();
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [sel, setSel] = useState(0);
  useEffect(() => {
    const ws = workspace?.slug;
    const pages = !ws
      ? []
      : viewer
      ? [
          { kind: 'page', name: tr('Observability'), to: `/ws/${ws}/observability` },
          { kind: 'page', name: tr('Reports'), to: `/ws/${ws}/reports` },
          { kind: 'page', name: tr('Notifications'), to: `/ws/${ws}/notifications` },
          { kind: 'page', name: tr('API tokens'), to: '/settings/tokens' },
        ]
      : [
          { kind: 'page', name: tr('Home'), to: `/ws/${ws}` },
          { kind: 'page', name: tr('APIs'), to: `/ws/${ws}/apis` },
          { kind: 'page', name: tr('Applications'), to: `/ws/${ws}/applications` },
          { kind: 'page', name: tr('Subscriptions to review'), to: `/ws/${ws}/subscriptions?status=pending` },
          { kind: 'page', name: tr('Requests to join the portal'), to: `/ws/${ws}/portal/users?view=requests` },
          { kind: 'page', name: tr('Users of the developer portal'), to: `/ws/${ws}/portal/users` },
          { kind: 'page', name: tr('Members of the workspace'), to: `/ws/${ws}/settings/members` },
          { kind: 'page', name: tr('Observability'), to: `/ws/${ws}/observability` },
          { kind: 'page', name: tr('Audit'), to: `/ws/${ws}/audit` },
          { kind: 'page', name: tr('Workspace settings'), to: `/ws/${ws}/settings` },
          { kind: 'page', name: tr('Developer portal'), to: `/ws/${ws}/portal` },
          { kind: 'page', name: tr('Developer portal settings'), to: `/ws/${ws}/portal/settings` },
          { kind: 'page', name: tr('Developer portal design'), to: `/ws/${ws}/portal/design` },
          { kind: 'page', name: tr('Notifications'), to: `/ws/${ws}/notifications` },
          { kind: 'page', name: tr('Gateway'), to: `/gateway` },
          { kind: 'page', name: tr('Global settings'), to: `/settings` },
        ];
    const wsItems = workspaces.map((w) => ({ kind: 'workspace', name: w.name, to: `/ws/${w.slug}` }));
    const local = [...pages, ...wsItems].filter((x) => !q || x.name.toLowerCase().includes(q.toLowerCase()));
    if (!q || !ws) {
      setResults(local);
      return;
    }
    const t = setTimeout(() => {
      wsApi(ws)
        .get(`/search?q=${encodeURIComponent(q)}`)
        .then((objs) => {
          const mapped = objs.map((o) => {
            if (viewer) {
              // what a viewer opens: the dashboards of the api, the plan, the application; the report of the team
              if (o.kind === 'api') return { kind: 'api', name: `${o.name} ${o.version}`, to: dashboardsPath(ws, { api: o.id }) };
              if (o.kind === 'plan') return { kind: 'plan', name: `${o.name} — ${o.api_name} ${o.version}`, to: dashboardsPath(ws, { api: o.api_id, plan: o.id }) };
              if (o.kind === 'application') return { kind: 'application', name: o.name, to: dashboardsPath(ws, { application: o.id }) };
              if (o.kind === 'team') return { kind: 'team', name: o.name, to: reportPath(ws, { team: o.id }) };
            }
            if (o.kind === 'api') return { kind: 'api', name: `${o.name} ${o.version}`, to: `/ws/${ws}/apis/${o.id}` };
            if (o.kind === 'plan') return { kind: 'plan', name: `${o.name} — ${o.api_name} ${o.version}`, to: `/ws/${ws}/apis/${o.api_id}/plans` };
            if (o.kind === 'application') return { kind: 'application', name: o.name, to: `/ws/${ws}/applications/${o.id}` };
            if (o.kind === 'subscription') return { kind: 'subscription', name: `${o.app_name} → ${o.api_name} (${o.status})`, to: `/ws/${ws}/subscriptions?open=${o.id}` };
            if (o.kind === 'team') return { kind: 'team', name: o.name, to: o.side === 'portal' ? `/ws/${ws}/portal/teams/${o.id}` : `/ws/${ws}/settings/teams/${o.id}` };
            if (o.kind === 'credential') return { kind: 'credential', name: o.client_id, to: `/ws/${ws}/subscriptions?open=${o.id}` };
            return { kind: o.kind, name: o.name || o.id, to: `/ws/${ws}` };
          });
          setResults([...mapped, ...local]);
          setSel(0);
        })
        .catch(() => setResults(local));
    }, 150);
    return () => clearTimeout(t);
  }, [q]);
  const go = (r) => {
    onClose();
    navigate(r.to);
  };
  return (
    <Modal title={tr('Search')} onClose={onClose} size="palette">
      <input
        className="input"
        autoFocus
        placeholder={tr('Search apis, plans, applications, subscriptions, client ids…')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setSel((s) => Math.min(s + 1, results.length - 1));
          if (e.key === 'ArrowUp') setSel((s) => Math.max(s - 1, 0));
          if (e.key === 'Enter' && results[sel]) go(results[sel]);
        }}
        aria-label={tr('search')}
      />
      <div style={{ maxHeight: 380, overflow: 'auto' }}>
        {results.map((r, i) => (
          <div key={i} className={`palette-item ${i === sel ? 'on' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => go(r)}>
            <span className="badge">{tr(r.kind)}</span>
            <span className="grow ellipsis">{r.name}</span>
          </div>
        ))}
        {!results.length && <div className="muted small" style={{ padding: 12 }}>{tr('No result')}</div>}
      </div>
    </Modal>
  );
}

// in-app notifications of the producers (requests to review, transfers to decide), polled. Each
// person reads them and marks them done on their own
export function useNotifications(ws) {
  const [data, setData] = useState({ unread: 0, items: [] });
  const load = () => ws && wsApi(ws).get('/notifications?limit=8').then(setData).catch(() => {});
  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [ws]);
  return {
    ...data,
    reload: load,
    markRead: (ids) => wsApi(ws).post('/notifications/read', ids ? { ids } : {}).then(load),
    markDone: (ids) => wsApi(ws).post('/notifications/done', { ids }).then(load),
  };
}

// the language of the console, remembered in this browser; every text is read again in it
function LanguageSwitch() {
  return (
    <div className="seg" role="radiogroup" aria-label={tr('Language')}>
      {LANGUAGES.map(([l, name]) => (
        <button
          key={l}
          role="radio"
          aria-checked={language() === l}
          className={language() === l ? 'on' : ''}
          title={name}
          onClick={() => {
            if (language() === l) return;
            chooseLanguage(l);
            window.location.reload();
          }}
        >
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

// the person signed in: notifications, theme, language, tokens, the documentation, sign out — one menu at the bottom left
function UserMenu({ user, ws, logout }) {
  const { navigate } = useRouter();
  const notes = useNotifications(ws);
  return (
    <Dropdown
      align="left"
      placement="up"
      width="100%"
      trigger={({ open, toggle }) => (
        <button
          className="ws-switch"
          style={{ border: 0, marginTop: 4 }}
          onClick={toggle}
          aria-label={notes.unread ? tr('user menu, {0} unread notifications', [notes.unread]) : tr('user menu')}
          aria-haspopup="menu"
        >
          <span className="ws-avatar avatar-with-dot" style={{ borderRadius: '50%' }}>
            {user.name.slice(0, 1).toUpperCase()}
            {notes.unread > 0 && <span className="avatar-dot" aria-hidden="true" />}
          </span>
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="bold ellipsis" style={{ display: 'block' }}>
              {user.name}
            </span>
            <span className="tiny faint ellipsis" style={{ display: 'block' }}>
              {user.email}
            </span>
          </span>
          {notes.unread > 0 && <span className="badge warning">{notes.unread}</span>}
        </button>
      )}
    >
      {ws && (
        <div className="menu-section">
          <div className="row menu-title">
            <Icon name="inbox" size={14} />
            <span className="grow">{tr('Notifications')}</span>
            {notes.unread > 0 && (
              <button
                className="btn xs ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  notes.markRead();
                }}
              >
                {tr('Mark all read')}
              </button>
            )}
          </div>
          <div style={{ maxHeight: 260, overflow: 'auto' }}>
            {notes.items.length ? (
              notes.items.map((n) => (
                <div key={n.id} className={`menu-note-row ${n.read_at ? '' : 'unread'}`}>
                  <button
                    className="menu-note"
                    onClick={() => {
                      if (!n.read_at) notes.markRead([n.id]);
                      if (n.link) navigate(`/ws/${ws}${n.link}`);
                    }}
                  >
                    <span className={n.read_at ? '' : 'bold'}>{n.title}</span>
                    {n.body && <span className="faint tiny">{n.body}</span>}
                    <span className="faint tiny">{fmtRelative(n.created_at)}</span>
                  </button>
                  <button
                    className="btn xs ghost icon"
                    title={tr('done: out of the list')}
                    aria-label={tr('mark "{0}" done', [n.title])}
                    onClick={(e) => {
                      e.stopPropagation();
                      notes.markDone([n.id]);
                    }}
                  >
                    <Icon name="check" size={14} />
                  </button>
                </div>
              ))
            ) : (
              <div className="muted small" style={{ padding: '6px 10px' }}>
                {tr('Nothing to deal with.')}
              </div>
            )}
          </div>
          <MenuItem icon="inbox" onClick={() => navigate(`/ws/${ws}/notifications`)}>
            <Tr text={'All notifications{0}'} args={[notes.total > notes.items.length ? ` (${notes.total})` : '']} />
          </MenuItem>
        </div>
      )}
      <div className="menu-section row" onClick={(e) => e.stopPropagation()}>
        <span className="small muted grow">{tr('Theme')}</span>
        <ThemeSwitch />
      </div>
      <div className="menu-section row" onClick={(e) => e.stopPropagation()}>
        <span className="small muted grow">{tr('Language')}</span>
        <LanguageSwitch />
      </div>
      <MenuItem icon="key" onClick={() => navigate('/settings/tokens')}>
        {tr('API tokens')}
      </MenuItem>
      <a className="btn ghost sm menu-link" href={DOCS_URL} target="_blank" rel="noopener noreferrer">
        <Icon name="doc" />
        <span className="grow">{tr('Documentation')}</span>
        <Icon name="external" size={12} />
      </a>
      <MenuItem icon="logout" onClick={logout}>
        {tr('Sign out')}
      </MenuItem>
      <a className="menu-product tiny faint" href={PRODUCT_URL} target="_blank" rel="noopener noreferrer">
        {PRODUCT_NAME}
      </a>
    </Dropdown>
  );
}

function GatewayPill() {
  const [st, setSt] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .get('/gateway/status')
        .then((s) => alive && setSt(s))
        .catch(() => alive && setSt({ health: { ok: false } }));
    load();
    const t = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const ok = st?.health?.ok;
  const waiting = (st?.queue?.pending || 0) + (st?.queue?.running || 0);
  const failed = st?.queue?.failed || 0;
  const drift = (st?.drift?.drifted || 0) + (st?.drift?.missing || 0);
  // it leads to what needs looking at first: a failed projection, a waiting one, then the drift
  const to = failed ? '/gateway?tasks_status=failed' : waiting ? '/gateway?tasks_status=pending' : drift ? '/gateway/drift' : '/gateway';
  const said = [failed && tr('{0} projection(s) failed', [failed]), waiting && tr('{0} waiting for the gateway', [waiting]), drift && tr('{0} drifted on the gateway', [drift])].filter(Boolean);
  return (
    <Link to={to} className="gw-pill" title={said.length ? said.join(' · ') : tr("the installation's Otoroshi cluster")}>
      <span className={`gw-dot ${st ? (ok ? 'ok' : 'ko') : ''}`} />
      <span className="grow"><Tr text={'Gateway {0}'} args={[st ? (ok ? tr('reachable') : tr('unreachable')) : '…']} /></span>
      {failed > 0 && <span className="badge negative" title={tr('{0} projection(s) failed: open the queue', [failed])}>{failed}</span>}
      {waiting > 0 && <span className="badge warning" title={tr('{0} projection(s) waiting for the gateway', [waiting])}>{waiting}</span>}
      {drift > 0 && <span className="badge negative" title={tr('{0} object(s) drifted on the gateway', [drift])}>{drift}</span>}
    </Link>
  );
}

// the workspace selector: its list scrolls inside a menu no taller than the window, a search above it
// once there are more than a few, and the creation of a workspace below it, in reach whatever the list
function WorkspaceSwitch({ workspaces, workspace, canCreate }) {
  const { navigate } = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(-1);
  const ref = useRef(null);
  const list = useRef(null);
  const searchable = workspaces.length > 8;
  // every word typed, in its name or its slug, in any order
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const needle = words.length > 0;
  const shown = needle ? workspaces.filter((w) => words.every((x) => `${w.name} ${w.slug}`.toLowerCase().includes(x))) : workspaces;
  const close = () => (setOpen(false), setQ(''), setAt(-1));
  // scrolls the list only: scrollIntoView would scroll the sidebar and the page with it
  const reveal = (el, center) => {
    const l = list.current;
    if (!l || !el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (center) l.scrollTop = top - (l.clientHeight - el.offsetHeight) / 2;
    else if (top < l.scrollTop) l.scrollTop = top;
    else if (bottom > l.scrollTop + l.clientHeight) l.scrollTop = bottom - l.clientHeight;
  };
  const go = (to) => (close(), navigate(to));
  useEffect(() => {
    if (!open) return;
    const out = (e) => !ref.current?.contains(e.target) && close();
    const esc = (e) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', out);
    document.addEventListener('keydown', esc);
    // the current workspace in view, however far down the list
    reveal(list.current?.querySelector('[aria-selected=true]'), true);
    return () => (document.removeEventListener('mousedown', out), document.removeEventListener('keydown', esc));
  }, [open]);
  // the one the arrows reach stays in view
  useEffect(() => {
    if (at >= 0) reveal(list.current?.children[at]);
  }, [at]);
  const keys = (e) => {
    if (e.key === 'ArrowDown') (e.preventDefault(), setAt(Math.min(at + 1, shown.length - 1)));
    else if (e.key === 'ArrowUp') (e.preventDefault(), setAt(Math.max(at - 1, 0)));
    else if (e.key === 'Enter' && shown[Math.max(at, 0)]) go(`/ws/${shown[Math.max(at, 0)].slug}`);
  };
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button className="ws-switch" onClick={() => (open ? close() : setOpen(true))} aria-label={tr('switch workspace')} aria-haspopup="listbox" aria-expanded={open}>
        <span className="ws-avatar">{(workspace?.name || '?').slice(0, 1).toUpperCase()}</span>
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="tiny faint" style={{ display: 'block' }}>
            {tr('Workspace')}
          </span>
          <span className="bold ellipsis" style={{ display: 'block' }}>
            {workspace?.name || tr('Select…')}
          </span>
        </span>
        <Icon name="chevronDown" />
      </button>
      {open && (
        <div className="card ws-menu">
          {searchable && (
            <div className="ws-menu-search">
              <Icon name="search" />
              <input
                autoFocus
                value={q}
                onChange={(e) => (setQ(e.target.value), setAt(e.target.value.trim() ? 0 : -1))}
                onKeyDown={keys}
                placeholder={tr('search workspaces, slugs')}
                aria-label={tr('search workspaces, slugs')}
              />
              <span className="faint tiny">{needle ? `${shown.length}/${workspaces.length}` : workspaces.length}</span>
            </div>
          )}
          <div className="ws-menu-list" role="listbox" ref={list} aria-label={tr('Workspace')}>
            {shown.map((w, i) => (
              <button
                key={w.id}
                role="option"
                aria-selected={w.slug === workspace?.slug}
                className={`ws-menu-item${i === at ? ' at' : ''}`}
                title={w.slug}
                onMouseEnter={() => setAt(i)}
                onClick={() => go(`/ws/${w.slug}`)}
              >
                <Icon name={w.slug === workspace?.slug ? 'check' : 'box'} />
                <span className="ellipsis">{w.name}</span>
              </button>
            ))}
            {!shown.length && <div className="faint small ws-menu-none">{tr('No workspace matches')}</div>}
          </div>
          {canCreate && (
            <div className="ws-menu-foot">
              <MenuItem icon="plus" onClick={() => go('/settings/workspaces')}>
                {tr('New workspace')}
              </MenuItem>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function Layout({ children }) {
  const { user, workspaces, workspace, me } = useSession();
  // the language of the console, the last one the person used: their notifications and emails are written in it
  useEffect(() => {
    api.put('/me/lang', { lang: language() }).catch(() => {});
  }, [user.id]);
  const single = me.installation?.tenancy === 'single';
  const { navigate, path } = useRouter();
  const [search, setSearch] = useState(false);
  const [pending, setPending] = useState(0);
  const [asking, setAsking] = useState(0);
  const [unread, setUnread] = useState(0);
  // the people of the workspace who answer the conversations of its portal
  const answers = ['admin', 'producer'].includes(workspace?.role) || user.is_admin;
  // a viewer reads the dashboards and the reports, nothing else
  const viewer = workspace?.role === 'viewer' && !user.is_admin;
  // the gateway, for those who operate on it somewhere
  const operates = user.is_admin || workspaces.some((w) => ['admin', 'producer'].includes(w.role));
  useEffect(() => {
    const on = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearch(true);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  useEffect(() => {
    if (!workspace || viewer) return;
    wsApi(workspace.slug)
      .get('/subscriptions?status=pending')
      .then((x) => setPending(x.length))
      .catch(() => {});
    // the people who ask to join the portal, for its administrators
    const askingNow = () =>
      (workspace.role === 'admin' || user.is_admin) &&
      wsApi(workspace.slug)
        .get('/membership-requests?status=pending&limit=1')
        .then((x) => setAsking(x.pending))
        .catch(() => {});
    askingNow();
    window.addEventListener('apim:requests', askingNow);
    const unreadNow = () =>
      answers &&
      wsApi(workspace.slug)
        .get('/conversations/unread')
        .then((x) => setUnread(x.count))
        .catch(() => {});
    unreadNow();
    // a conversation read, or answered: counted again at once
    window.addEventListener('apim:messages', unreadNow);
    return () => (window.removeEventListener('apim:messages', unreadNow), window.removeEventListener('apim:requests', askingNow));
    // again on every page: a review made elsewhere takes it down
  }, [workspace?.slug, path]);
  const ws = workspace?.slug;
  const logout = async () => {
    await api.post('/auth/logout').catch(() => {});
    window.location.href = '/backoffice/';
  };
  return (
    <div className="app">
      <aside className="sidebar" aria-label={tr('main navigation')}>
        {/* the brand leads home: the home of the current workspace */}
        <Link to={ws ? (viewer ? `/ws/${ws}/observability` : `/ws/${ws}`) : '/'} className="brand" aria-label={tr('home')}>
          <img className="brand-mark" src={brandIcon} alt="" />
          <div>
            <div className="brand-name">{tr('API Management')}</div>
            <div className="brand-sub">{tr('Otoroshi')}</div>
          </div>
        </Link>
        {/* the workspace selector opens the sidebar: it sets the context of everything below. A
            single-workspace installation has none */}
        {!single && (workspaces.length > 1 || user.is_admin) ? <WorkspaceSwitch workspaces={workspaces} workspace={workspace} canCreate={user.is_admin} /> : null}
        <button className="search-trigger" onClick={() => setSearch(true)}>
          <Icon name="search" />
          <span className="grow" style={{ textAlign: 'left' }}>
            {tr('Search')}
          </span>
          <span className="kbd">{tr('⌘K')}</span>
        </button>
        {ws && viewer && (
          <>
            <NavLink to={`/ws/${ws}/observability`} icon="chart">
              {tr('Observability')}
            </NavLink>
            <NavLink to={`/ws/${ws}/reports`} icon="doc">
              {tr('Reports')}
            </NavLink>
          </>
        )}
        {ws && !viewer && (
          <>
            <NavLink to={`/ws/${ws}`} icon="home" exact>
              {tr('Home')}
            </NavLink>
            <NavLink to={`/ws/${ws}/apis`} icon="api" count={pending} countTitle={tr('{0} subscription requests waiting for review', [pending])} also={[`/ws/${ws}/policy-groups`, `/ws/${ws}/shared-resources`, `/ws/${ws}/dictionaries`]}>
              {tr('APIs')}
            </NavLink>
            <NavLink to={`/ws/${ws}/applications`} icon="apps">
              {tr('Applications')}
            </NavLink>
            {answers && (
              <NavLink to={`/ws/${ws}/messages`} icon="inbox" count={unread} countTitle={tr('{0} conversation(s) waiting for an answer', [unread])}>
                {tr('Messages')}
              </NavLink>
            )}
            <NavLink to={`/ws/${ws}/portal`} icon="globe" count={asking} countTitle={tr('{0} people asking to join the portal', [asking])}>
              {tr('Developer portal')}
            </NavLink>
            <NavLink to={`/ws/${ws}/observability`} icon="chart">
              {tr('Observability')}
            </NavLink>
            <NavLink to={`/ws/${ws}/reports`} icon="doc">
              {tr('Reports')}
            </NavLink>
            <NavLink to={`/ws/${ws}/audit`} icon="audit">
              {tr('Audit')}
            </NavLink>
            <NavLink to={`/ws/${ws}/settings`} icon="settings">
              {tr('Workspace settings')}
            </NavLink>
          </>
        )}
        <div className="sidebar-bottom">
          {operates && <GatewayPill />}
          {user.is_admin && (
            <NavLink to="/settings" icon="settings">
              {tr('Global settings')}
            </NavLink>
          )}
          <UserMenu user={user} ws={ws} logout={logout} />
        </div>
      </aside>
      <main className="main">{children}</main>
      {search && <SearchPalette onClose={() => setSearch(false)} />}
    </div>
  );
}

export function PageHead({ title, sub, actions, crumbs }) {
  return (
    <>
      {crumbs && (
        <div className="crumbs">
          {crumbs.map((c, i) => (
            <React.Fragment key={i}>
              {i > 0 && <Icon name="chevronRight" size={12} />}
              {c.to ? <Link to={c.to}>{c.label}</Link> : <span>{c.label}</span>}
            </React.Fragment>
          ))}
        </div>
      )}
      <div className="page-head">
        <div className="grow">
          <h1>{title}</h1>
          {sub && <div className="sub">{sub}</div>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
    </>
  );
}
