import React, { useEffect, useRef, useState } from 'react';
import { Link, useQuery, useRouter } from '../../shared/router.jsx';
import { Callout, Field, Input, errorMessage } from '../../shared/ui.jsx';
import { api, runtime, usePortal } from '../context.jsx';
import { pickLang, useI18n, useT } from '../i18n.jsx';
import { JoinQuestions, answered, safeNext, useJoinForm } from './Join.jsx';

// after signing in or up: a member goes on, a person who is not one goes to join the portal
const after = (r, next) => (r?.joining && r.joining.status !== 'member' ? `/join${next ? `?next=${encodeURIComponent(next)}` : ''}` : safeNext(next));

// what went wrong, said in the language of the portal when it is known: a sign-in slowed down after
// failures, wrong credentials
function authError(t, err) {
  if (err?.status === 429) return t('auth.throttled', { seconds: err.details?.retry_after ?? '…' });
  if (err?.status === 401) return t('auth.invalid');
  return errorMessage(err);
}

// the token of a link of an email, taken from the url once read: it is not left in the history
function useLinkToken() {
  const { path, navigate } = useRouter();
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token'));
  useEffect(() => {
    if (token) navigate(path, { replace: true });
  }, [token]);
  return token;
}

function AuthCard({ title, subtitle, children, footer }) {
  return (
    <div className="pt-container pt-auth">
      <div className="card pt-auth-card">
        <div className="card-body col gap-16">
          <div>
            <h1>{title}</h1>
            {subtitle && <p className="muted mt-8">{subtitle}</p>}
          </div>
          {children}
        </div>
      </div>
      {footer && <p className="center muted small mt-16">{footer}</p>}
    </div>
  );
}

export function SignIn() {
  const t = useT();
  const { lang } = useI18n();
  const { portal, design, reload } = usePortal();
  const { navigate } = useRouter();
  const [params] = useQuery();
  const next = params.get('next');
  const ssoError = params.get('error');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/auth/login', { email, password, lang });
      await reload();
      navigate(after(r, next));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthCard
      title={t('auth.signin.title')}
      subtitle={t('auth.signin.subtitle', { portal: pickLang(design?.texts?.title, document.documentElement.lang, portal?.defaultLanguage) })}
      footer={
        portal?.selfSignup && portal?.localLogin !== false && (
          <>
            {t('auth.noaccount')}{' '}
            <Link to={`/signup${next ? `?next=${encodeURIComponent(next)}` : ''}`} className="link">
              {t('nav.signup')}
            </Link>
          </>
        )
      }
    >
      {next && <Callout kind="info">{t('auth.required')}</Callout>}
      {ssoError && <Callout kind="negative">{ssoError}</Callout>}
      {/* the workspace's own identity provider (one IdP per portal) */}
      {portal?.sso && (
        <>
          <a className="btn primary" href={`${runtime.base}/front/api/auth/oidc/login?next=${encodeURIComponent(safeNext(next))}`}>
            {t('auth.sso', { label: portal.sso.label })}
          </a>
          {portal?.localLogin !== false && <div className="center faint small">{t('auth.or')}</div>}
        </>
      )}
      {portal?.localLogin !== false && (
      <form className="col gap-16" onSubmit={submit}>
        <Field label={t('auth.email')}>
          <Input type="email" value={email} onChange={setEmail} autoComplete="email" required autoFocus aria-label={t('auth.email')} />
        </Field>
        <Field label={t('auth.password')}>
          <Input type="password" value={password} onChange={setPassword} autoComplete="current-password" required aria-label={t('auth.password')} />
        </Field>
        <div className="small">
          <Link to={`/forgot-password${email ? `?email=${encodeURIComponent(email)}` : ''}`} className="link">
            {t('auth.forgot.link')}
          </Link>
        </div>
        {error && <Callout kind="negative">{authError(t, error)}</Callout>}
        <button className={`btn ${portal?.sso ? '' : 'primary'}`} type="submit" disabled={busy}>
          {busy ? <span className="spinner" /> : t('auth.submit.signin')}
        </button>
      </form>
      )}
    </AuthCard>
  );
}

export function SignUp() {
  const t = useT();
  const { portal, design, reload } = usePortal();
  const { navigate } = useRouter();
  const [params] = useQuery();
  const next = params.get('next');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setForm({ ...form, [k]: v });
  // the questions of the workspace, asked with the account
  const join = useJoinForm().form;
  const [answers, setAnswers] = useState({});
  const [motivation, setMotivation] = useState('');
  const { lang } = useI18n();
  // the email of the sign-up is verified before the account exists: the link sent to it
  const [sentTo, setSentTo] = useState(null);
  if (!portal?.selfSignup)
    return (
      <AuthCard title={t('auth.signup.title')}>
        <Callout kind="info">{t('auth.signupDisabled')}</Callout>
        <Link to="/signin" className="btn">
          {t('nav.signin')}
        </Link>
      </AuthCard>
    );
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/signup', { ...form, answers, motivation, next: next || null, lang });
      setSentTo(form.email);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  if (sentTo)
    return (
      <AuthCard title={t('auth.verify.sent.title')} subtitle={t('auth.verify.sent.text', { email: sentTo })}>
        <Callout kind="info">{t('auth.verify.sent.hint')}</Callout>
        <button className="btn" onClick={() => setSentTo(null)}>
          {t('auth.verify.sent.again')}
        </button>
      </AuthCard>
    );
  return (
    <AuthCard
      title={t('auth.signup.title')}
      subtitle={t('auth.signup.subtitle', { portal: pickLang(design?.texts?.title, document.documentElement.lang, portal?.defaultLanguage) })}
      footer={
        <>
          {t('auth.hasaccount')}{' '}
          <Link to={`/signin${next ? `?next=${encodeURIComponent(next)}` : ''}`} className="link">
            {t('nav.signin')}
          </Link>
        </>
      }
    >
      <form className="col gap-16" onSubmit={submit}>
        <Field label={t('auth.name')}>
          <Input value={form.name} onChange={set('name')} autoComplete="name" required autoFocus aria-label={t('auth.name')} />
        </Field>
        <Field label={t('auth.email')}>
          <Input type="email" value={form.email} onChange={set('email')} autoComplete="email" required aria-label={t('auth.email')} />
        </Field>
        <Field label={t('auth.password')} hint={t('auth.password.hint')}>
          <Input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" minLength={8} required aria-label={t('auth.password')} />
        </Field>
        <JoinQuestions form={join} answers={answers} setAnswers={setAnswers} motivation={motivation} setMotivation={setMotivation} />
        {join?.approval && <Callout kind="info">{t('auth.signup.approval')}</Callout>}
        {error && <Callout kind="negative">{authError(t, error)}</Callout>}
        <button className="btn primary" type="submit" disabled={busy || !join || !answered(join, answers, motivation)}>
          {busy ? <span className="spinner" /> : join?.approval ? t('auth.submit.ask') : t('auth.submit.signup')}
        </button>
      </form>
    </AuthCard>
  );
}

// the link of a sign-up, opened: the account made, signed in, then on to where the sign-up was going
export function VerifyEmail() {
  const t = useT();
  const { reload } = usePortal();
  const { navigate } = useRouter();
  const token = useLinkToken();
  const [error, setError] = useState(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!token) return setError(new Error(t('auth.verify.invalid')));
    api
      .post('/auth/verify', { token })
      .then(async (r) => {
        await reload();
        navigate(after(r, r.next), { replace: true });
      })
      .catch((err) => setError(err?.status === 404 ? new Error(t('auth.verify.invalid')) : err));
  }, [token]);
  return (
    <AuthCard title={t('auth.verify.title')}>
      {error ? (
        <>
          <Callout kind="negative">{errorMessage(error)}</Callout>
          <Link to="/signup" className="btn">
            {t('nav.signup')}
          </Link>
        </>
      ) : (
        <div className="row gap-8 muted">
          <span className="spinner" /> {t('auth.verify.working')}
        </div>
      )}
    </AuthCard>
  );
}

// a forgotten password: a link sent to the address — the same answer whether it has an account or not
export function ForgotPassword() {
  const t = useT();
  const { lang } = useI18n();
  const [params] = useQuery();
  const [email, setEmail] = useState(params.get('email') || '');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/password/forgot', { email, lang });
      setSent(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthCard
      title={t('auth.forgot.title')}
      subtitle={sent ? null : t('auth.forgot.subtitle')}
      footer={
        <Link to="/signin" className="link">
          {t('nav.signin')}
        </Link>
      }
    >
      {sent ? (
        <Callout kind="info">{t('auth.forgot.sent', { email })}</Callout>
      ) : (
        <form className="col gap-16" onSubmit={submit}>
          <Field label={t('auth.email')}>
            <Input type="email" value={email} onChange={setEmail} autoComplete="email" required autoFocus aria-label={t('auth.email')} />
          </Field>
          {error && <Callout kind="negative">{authError(t, error)}</Callout>}
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? <span className="spinner" /> : t('auth.forgot.submit')}
          </button>
        </form>
      )}
    </AuthCard>
  );
}

// the link of a password reset, opened: a new password, every other session ended
export function ResetPassword() {
  const t = useT();
  const token = useLinkToken();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (password !== confirm) return setError(new Error(t('auth.reset.mismatch')));
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/password/reset', { token, password });
      setDone(true);
    } catch (err) {
      setError(err?.status === 404 ? new Error(t('auth.reset.invalid')) : err);
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <AuthCard title={t('auth.reset.title')}>
        <Callout kind="positive">{t('auth.reset.done')}</Callout>
        <Link to="/signin" className="btn primary">
          {t('nav.signin')}
        </Link>
      </AuthCard>
    );
  return (
    <AuthCard title={t('auth.reset.title')} subtitle={t('auth.reset.subtitle')}>
      {!token ? (
        <>
          <Callout kind="negative">{t('auth.reset.invalid')}</Callout>
          <Link to="/forgot-password" className="btn">
            {t('auth.forgot.title')}
          </Link>
        </>
      ) : (
        <form className="col gap-16" onSubmit={submit}>
          <Field label={t('auth.reset.password')} hint={t('auth.password.hint')}>
            <Input type="password" value={password} onChange={setPassword} autoComplete="new-password" minLength={8} required autoFocus aria-label={t('auth.reset.password')} />
          </Field>
          <Field label={t('auth.reset.confirm')}>
            <Input type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" minLength={8} required aria-label={t('auth.reset.confirm')} />
          </Field>
          {error && (
            <Callout kind="negative">
              {authError(t, error)}
              {error.message === t('auth.reset.invalid') && (
                <>
                  {' '}
                  <Link to="/forgot-password" className="link">
                    {t('auth.reset.again')}
                  </Link>
                </>
              )}
            </Callout>
          )}
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? <span className="spinner" /> : t('auth.reset.submit')}
          </button>
        </form>
      )}
    </AuthCard>
  );
}
