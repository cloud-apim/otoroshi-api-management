// Email: the notifications of a workspace sent to its people, when its administrators turn it on — to
// the people of its portal, to its producers — then kind by kind; a person of the portal does not
// choose. The transport is the installation's: SMTP (nodemailer), or a provider over its HTTP API
// (Mailgun, Mailjet, SendGrid); `log` writes them to the log of the product, for development.
//
// Never in the request path: a notification queues its emails (a task), and each person's email of
// a notification is sent once, whatever the retries.
//
// Every email the product writes is kept with what it says, for the installation administrators to
// read in Global settings › Email: sealed, wiped after CONTENT_DAYS. Without a transport it is kept
// there instead of being sent (status `kept`): a proof of concept without SMTP still reads the links
// of its emails — verifying a sign-up, resetting a password.

import { config } from '../config.js';
import { db, newId } from '../db/index.js';
import { open, seal } from './secrets.js';
import { managed } from './declared.js';
import { registerTaskHandler } from './tasks.js';
import { portalUrl } from '../portal-exposure.js';
import { EMAIL_WORDS, inLanguage, langOf } from './notification-texts.js';
import { likePattern } from '../http/paging.js';
import { observeDelivery } from '../metrics/instance.js';

export const TRANSPORTS = ['none', 'smtp', 'mailgun', 'mailjet', 'sendgrid', 'log'];
export const SMTP_SECURITY = ['starttls', 'tls', 'none'];
const PROVIDER_BASE = {
  mailgun: { us: 'https://api.mailgun.net', eu: 'https://api.eu.mailgun.net' },
  mailjet: 'https://api.mailjet.com',
  sendgrid: 'https://api.sendgrid.com',
};

// the kinds of notification a workspace sends by email, per face: what its settings turn on or off
export const EMAIL_KINDS = {
  portal: [
    'subscription.accept',
    'subscription.grant',
    'subscription.reject',
    'subscription.suspend',
    'subscription.resume',
    'subscription.close',
    'subscription.expire',
    'subscription.renew',
    'subscription.renew.payment',
    'subscription.renew.decline',
    'subscription.ending',
    'subscription.expiring',
    'credential.expiring',
    'credential.rotating',
    'subscription.quota',
    'subscription.payment',
    'subscription.payment.suspended',
    'subscription.payment.resumed',
    'subscription.payment.canceled',
    'subscription.transfer',
    'subscription.transfer.payment',
    'subscription.transfer.consent',
    'subscription.transfer.decline',
    'subscription.step',
    'api.announcement',
    'api.deprecated',
    'api.archived',
    'message.reply',
    'membership.accept',
    'membership.reject',
    'membership.step',
    'team.invite',
    'team.owner',
    'application.move',
    'access.accept',
    'access.reject',
  ],
  console: ['credential.expiring', 'credential.rotating', 'subscription.quota', 'application.move', 'api.move', 'api.transfer.request', 'api.transfer.decline', 'access.request', 'subscription.request', 'subscription.step.failed', 'subscription.grant', 'subscription.renew.request', 'subscription.transfer.request', 'subscription.transfer.decline', 'pin.behind', 'webhook.failing', 'webhook.disabled', 'message.received', 'membership.request', 'membership.step.failed', 'membership.change'],
};

const env = process.env;
let cached = null;

// the transport of the installation: the one it declares (server/domain/declared.js), else its stored
// settings; the APIM_EMAIL_* variables by default
export async function emailSettings() {
  if (cached && cached.at > Date.now() - 5000) return cached.value;
  const value = completeEmail(managed('email') || (await db`select value from settings where key = 'email'`)[0]?.value || {});
  cached = { at: Date.now(), value };
  return value;
}

// a transport as stored or declared, completed: the APIM_EMAIL_* variables, then the defaults
export function completeEmail(stored = {}) {
  const smtp = stored.smtp || {};
  return {
    transport: stored.transport || env.APIM_EMAIL_TRANSPORT || 'none',
    from: stored.from || env.APIM_EMAIL_FROM || '',
    smtp: {
      host: smtp.host || env.APIM_EMAIL_SMTP_HOST || '',
      port: Number(smtp.port || env.APIM_EMAIL_SMTP_PORT || 587),
      security: smtp.security || env.APIM_EMAIL_SMTP_SECURITY || 'starttls',
      user: smtp.user || env.APIM_EMAIL_SMTP_USER || '',
      password: open(smtp.password) || env.APIM_EMAIL_SMTP_PASSWORD || '',
    },
    apiKey: open(stored.apiKey) || env.APIM_EMAIL_API_KEY || '',
    apiSecret: open(stored.apiSecret) || env.APIM_EMAIL_API_SECRET || '',
    domain: stored.domain || env.APIM_EMAIL_DOMAIN || '',
    region: stored.region || env.APIM_EMAIL_REGION || 'us',
    apiBase: stored.apiBase || env.APIM_EMAIL_API_BASE || '',
  };
}

export function invalidateEmailSettings() {
  cached = null;
}

// how long what an email says is kept: its row stays, its content is wiped
export const CONTENT_DAYS = 7;
const sealContent = (text, html) => seal(JSON.stringify({ text, html: html || null }));
const contentUntil = () => new Date(Date.now() + CONTENT_DAYS * 86400000);

// one email written by the product, outside a notification — the test, the emails of an account —:
// sent through the transport, or kept when the installation has none (or one that is not ready); its
// content kept either way. Its status: sent, failed (its error), or kept
// `attachments`: [{ filename, contentType, content: a Buffer }] — sent with the email; the copy kept names them, without
// their bytes
export async function deliver({ to, subject, text, html, kind, workspaceId = null, userId = null, attachments = [] }, s = null) {
  s ??= await emailSettings();
  let status = 'kept';
  let error = null;
  let id = null;
  if (emailReady(s)) {
    try {
      id = (await sendEmail({ to, subject, text, html, attachments }, s))?.id || null;
      status = 'sent';
    } catch (e) {
      status = 'failed';
      error = String(e.message || e).slice(0, 500);
    }
    observeDelivery('email', status === 'sent');
  } else if (s.transport !== 'none') {
    error = `not sent: ${emailProblems(s).join('; ')}`.slice(0, 500);
  }
  const rowId = newId('mail');
  const attached = attachments.length ? `\n\n${attachments.map((a) => `[attached: ${a.filename}, ${a.content.length} bytes]`).join('\n')}` : '';
  await db`insert into email_deliveries (id, user_id, workspace_id, kind, address, subject, status, error, content, content_until)
    values (${rowId}, ${userId}, ${workspaceId}, ${kind}, ${to}, ${subject}, ${status}, ${error}, ${sealContent(text + attached, html)}, ${contentUntil()})`;
  return { status, error, id, delivery: rowId };
}

// "API portal <no-reply@example.com>", or the address alone
export function parseAddress(value) {
  const s = String(value || '').trim();
  const m = /^(.*)<([^>]+)>$/.exec(s);
  const email = (m ? m[2] : s).trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  return { name: m ? m[1].trim().replace(/^"|"$/g, '') : '', email };
}

// what a transport lacks, said plainly
export function emailProblems(s) {
  if (!TRANSPORTS.includes(s.transport)) return [`unknown transport ${s.transport}: ${TRANSPORTS.join(', ')}`];
  if (s.transport === 'none') return [];
  const out = [];
  if (!parseAddress(s.from)) out.push('a from address is needed, e.g. "API portal <no-reply@example.com>"');
  if (s.transport === 'smtp') {
    if (!s.smtp.host) out.push('the host of the SMTP server is needed');
    if (!SMTP_SECURITY.includes(s.smtp.security)) out.push(`the security of SMTP is one of ${SMTP_SECURITY.join(', ')}`);
  }
  if (['mailgun', 'mailjet', 'sendgrid'].includes(s.transport) && !s.apiKey) out.push(`the API key of ${s.transport} is needed`);
  if (s.transport === 'mailgun' && !s.domain) out.push('the sending domain of Mailgun is needed');
  if (s.transport === 'mailgun' && !['us', 'eu'].includes(s.region)) out.push('the region of Mailgun is us or eu');
  if (s.transport === 'mailjet' && !s.apiSecret) out.push('the secret key of Mailjet is needed');
  return out;
}

export const emailReady = (s) => s.transport !== 'none' && !emailProblems(s).length;

const baseOf = (s) => (s.apiBase || (s.transport === 'mailgun' ? PROVIDER_BASE.mailgun[s.region] || PROVIDER_BASE.mailgun.us : PROVIDER_BASE[s.transport])).replace(/\/$/, '');
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

async function answered(res, provider) {
  if (res.ok) return res.json().catch(() => ({}));
  const text = await res.text().catch(() => '');
  throw new Error(`${provider} answered ${res.status}${text ? `: ${text.slice(0, 300)}` : ''}`);
}

// one email, through the transport of the installation; what the transport answers, or an error
export async function sendEmail({ to, subject, text, html, attachments = [] }, s = null) {
  s ??= await emailSettings();
  if (s.transport === 'none') throw new Error('no email transport is set for this installation');
  const problems = emailProblems(s);
  if (problems.length) throw new Error(problems.join('; '));
  const from = parseAddress(s.from);
  const timeout = AbortSignal.timeout(20000);
  switch (s.transport) {
    case 'log':
      console.log(`[apim] email to ${to} — ${subject}\n${text}${attachments.map((a) => `\n[attached: ${a.filename}, ${a.content.length} bytes]`).join('')}`);
      return { id: newId('mail') };
    case 'smtp': {
      const { default: nodemailer } = await import('nodemailer');
      const transport = nodemailer.createTransport({
        host: s.smtp.host,
        port: s.smtp.port,
        secure: s.smtp.security === 'tls',
        requireTLS: s.smtp.security === 'starttls',
        ignoreTLS: s.smtp.security === 'none',
        auth: s.smtp.user ? { user: s.smtp.user, pass: s.smtp.password } : undefined,
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 30000,
      });
      try {
        const info = await transport.sendMail({ from: s.from, to, subject, text, html, attachments: attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })) });
        return { id: info.messageId };
      } finally {
        transport.close();
      }
    }
    case 'mailgun': {
      // with files, a multipart form
      let body = new URLSearchParams({ from: s.from, to, subject, text, ...(html ? { html } : {}) });
      if (attachments.length) {
        const form = new FormData();
        for (const [k, v] of body) form.append(k, v);
        for (const a of attachments) form.append('attachment', new Blob([a.content], { type: a.contentType }), a.filename);
        body = form;
      }
      const res = await fetch(`${baseOf(s)}/v3/${encodeURIComponent(s.domain)}/messages`, { method: 'POST', headers: { authorization: basic('api', s.apiKey) }, body, signal: timeout });
      return { id: (await answered(res, 'Mailgun')).id || null };
    }
    case 'mailjet': {
      const message = {
        From: { Email: from.email, ...(from.name ? { Name: from.name } : {}) },
        To: [{ Email: to }],
        Subject: subject,
        TextPart: text,
        ...(html ? { HTMLPart: html } : {}),
        ...(attachments.length ? { Attachments: attachments.map((a) => ({ ContentType: a.contentType, Filename: a.filename, Base64Content: Buffer.from(a.content).toString('base64') })) } : {}),
      };
      const res = await fetch(`${baseOf(s)}/v3.1/send`, { method: 'POST', headers: { authorization: basic(s.apiKey, s.apiSecret), 'content-type': 'application/json' }, body: JSON.stringify({ Messages: [message] }), signal: timeout });
      const out = await answered(res, 'Mailjet');
      return { id: out.Messages?.[0]?.To?.[0]?.MessageID ?? null };
    }
    case 'sendgrid': {
      const content = [{ type: 'text/plain', value: text }, ...(html ? [{ type: 'text/html', value: html }] : [])];
      const res = await fetch(`${baseOf(s)}/v3/mail/send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${s.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: to }] }],
          from: { email: from.email, ...(from.name ? { name: from.name } : {}) },
          subject,
          content,
          ...(attachments.length ? { attachments: attachments.map((a) => ({ content: Buffer.from(a.content).toString('base64'), filename: a.filename, type: a.contentType, disposition: 'attachment' })) } : {}),
        }),
        signal: timeout,
      });
      await answered(res, 'SendGrid');
      return { id: res.headers.get('x-message-id') };
    }
  }
}

// what a workspace sends by email: off unless its administrators turn a face on; then every kind of
// that face, but the ones turned off
export function normalizeWorkspaceEmail(input = {}) {
  const out = {};
  for (const face of Object.keys(EMAIL_KINDS)) {
    const f = input[face] || {};
    const kinds = {};
    for (const [k, v] of Object.entries(f.kinds || {})) if (EMAIL_KINDS[face].includes(k) && v === false) kinds[k] = false;
    out[face] = { enabled: !!f.enabled, kinds };
  }
  return out;
}

export const wantsEmail = (cfg, face, kind) => !!cfg?.[face]?.enabled && EMAIL_KINDS[face]?.includes(kind) && cfg[face].kinds?.[kind] !== false;

// whether a notification of a kind goes by email in a workspace — and when it does not, why: the
// installation has no transport, the workspace sends no email to that face, or not for that kind
export async function emailDelivery(ws, face, kind) {
  const cfg = normalizeWorkspaceEmail(ws?.email || {});
  if (!cfg[face]?.enabled) return { email: false, reason: 'workspace' };
  if (cfg[face].kinds?.[kind] === false) return { email: false, reason: 'kind' };
  if (!emailReady(await emailSettings())) return { email: false, reason: 'transport' };
  return { email: true, reason: null };
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// the email of a notification, in a language: its title, its text, a link to where it is dealt with — the
// portal of the workspace, or the console
export function renderNotification(ws, n, lang = 'en') {
  const words = EMAIL_WORDS[langOf(lang)];
  const note = inLanguage(n, lang);
  const base = (n.face === 'portal' ? portalUrl(ws.slug) || `${config.publicUrl}/${ws.slug}/` : `${config.publicUrl}/backoffice/ws/${ws.slug}/`).replace(/\/$/, '');
  const link = `${base}${n.link || ''}`;
  const where = n.face === 'portal' ? words.portal(ws.name) : words.console(ws.name);
  const text = [note.title, note.body, `${words.open}: ${link}`, `—\n${words.because(where)}`].filter(Boolean).join('\n\n');
  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.5;color:#1a1d21;max-width:560px">
<p style="font-size:17px;font-weight:600;margin:0 0 12px">${escapeHtml(note.title)}</p>
${note.body ? `<p style="margin:0 0 16px">${escapeHtml(note.body)}</p>` : ''}<p style="margin:0 0 24px"><a href="${escapeHtml(link)}" style="color:#0061bd">${escapeHtml(words.open)}</a></p>
<p style="font-size:12px;color:#6b7280;margin:0">${escapeHtml(words.because(where))}</p>
</div>`;
  return { subject: note.title, text, html };
}

// the email of a notification of the portal: in the layout of the portal, its text the one its design sets
// for the kind in that language — the product's otherwise —, the values of the notification its variables
export async function portalNotificationEmail(ws, published, n, lang) {
  const { portalNameOf, writePortalEmail } = await import('./portal-emails.js');
  const design = published?.design || null;
  const words = EMAIL_WORDS[langOf(lang)];
  const base = (portalUrl(ws.slug) || `${config.publicUrl}/${ws.slug}/`).replace(/\/$/, '');
  const name = portalNameOf(published, ws, lang);
  const link = `${base}${n.link || ''}`;
  // the product's text: the notification as its reader reads it — one of before, as it was written
  const note = inLanguage(n, lang);
  const fallback = { subject: '{% $notification_title %}', body: `{% $notification_body %}\n\n{% button href=$link %}${words.open}{% /button %}` };
  const values = { ...(n.values || {}), notification_title: note.title, notification_body: note.body, link };
  const { subject, text, html } = writePortalEmail({ design, base, portalName: name, kind: n.kind, lang, values, fallback, footer: words.because(words.portal(name)) });
  return { subject, text, html };
}

// the emails of a notification: each person it is addressed to — a person, or the members of a team —
// once; a failed one is tried again with the task, the sent ones never twice
registerTaskHandler('email_notification', async ({ notification_id }) => {
  const n = (await db`select * from notifications where id = ${notification_id}`)[0];
  if (!n) return { skipped: 'the notification is gone' };
  const ws = (await db`select id, slug, name, email, portal from workspaces where id = ${n.workspace_id}`)[0];
  if (!ws || !wantsEmail(ws.email, n.face, n.kind)) return { skipped: 'not sent by email in this workspace' };
  const s = await emailSettings();
  // without a transport — or one that is not ready —, each email is kept for the administrators to read
  const ready = emailReady(s);
  const keptError = ready || s.transport === 'none' ? null : `not sent: ${emailProblems(s).join('; ')}`.slice(0, 500);
  const people = n.user_id
    ? await db`select id, email, lang from users where id = ${n.user_id}`
    : await db`select u.id, u.email, u.lang from team_members tm join users u on u.id = tm.user_id where tm.team_id = ${n.team_id}`;
  const sent = new Set((await db`select user_id from email_deliveries where notification_id = ${n.id} and status in ('sent', 'kept')`).map((r) => r.user_id));
  let done = 0;
  const errors = [];
  // a notification of the portal is written in its layout, its text the one its design sets (portal-emails.js)
  const published = n.face === 'portal' ? await (await import('./portal-design.js')).publishedDesign(ws).catch(() => null) : null;
  for (const p of people) {
    if (!p.email || sent.has(p.id)) continue;
    // in the language of its reader: the last one they used, the default one of the portal otherwise
    const lang = p.lang || (n.face === 'portal' ? ws.portal?.defaultLanguage : null) || 'en';
    const message = n.face === 'portal' ? await portalNotificationEmail(ws, published, n, lang) : renderNotification(ws, n, lang);
    let error = keptError;
    let status = 'kept';
    if (ready) {
      try {
        await sendEmail({ to: p.email, ...message }, s);
        status = 'sent';
        done++;
      } catch (e) {
        error = String(e.message || e).slice(0, 500);
        status = 'failed';
        errors.push(error);
      }
      observeDelivery('email', status === 'sent');
    }
    await db`insert into email_deliveries (id, notification_id, user_id, workspace_id, kind, address, subject, status, error, content, content_until)
      values (${newId('mail')}, ${n.id}, ${p.id}, ${ws.id}, ${n.kind}, ${p.email}, ${message.subject}, ${status}, ${error}, ${sealContent(message.text, message.html)}, ${contentUntil()})
      on conflict (notification_id, user_id) where notification_id is not null
      do update set status = excluded.status, error = excluded.error, content = excluded.content, content_until = excluded.content_until, updated_at = now()`;
  }
  if (errors.length) throw new Error(`${errors.length} email(s) not sent: ${errors[0]}`);
  return ready ? { sent: done } : { kept: people.filter((p) => p.email && !sent.has(p.id)).length };
});

// a test from the settings: to an address, recorded beside the others
export async function sendTestEmail(to, s = null) {
  s ??= await emailSettings();
  const subject = 'A test email from Otoroshi API Management';
  const text = `This email says that the transport of this installation sends: ${config.publicUrl}.`;
  const out = await deliver({ to, subject, text, html: `<p>${escapeHtml(text)}</p>`, kind: 'test' }, s);
  return { sent: out.status === 'sent', kept: out.status === 'kept', error: out.error, id: out.id, delivery: out.delivery };
}

// the emails sent, failed or kept, the most recent first: searched by address, subject, kind
export async function listDeliveries({ q = '', status = null, limit = 50, offset = 0 } = {}) {
  const pattern = q ? likePattern(q) : null;
  const where = () => db`(${pattern}::text is null or d.address ilike ${pattern} or d.subject ilike ${pattern} or d.kind ilike ${pattern} or w.slug ilike ${pattern})
    and (${status}::text is null or d.status = ${status})`;
  const [items, [{ total }]] = await Promise.all([
    db`select d.id, d.address, d.subject, d.kind, d.status, d.error, d.created_at, d.updated_at, w.slug as workspace,
        d.content is not null as has_content, d.content_until
      from email_deliveries d left join workspaces w on w.id = d.workspace_id where ${where()} order by d.created_at desc limit ${limit} offset ${offset}`,
    db`select count(*)::int as total from email_deliveries d left join workspaces w on w.id = d.workspace_id where ${where()}`,
  ]);
  return { items, total, limit, offset };
}

// one email, with what it says while it is kept: its text and its html
export async function readDelivery(id) {
  const d = (await db`select d.*, w.slug as workspace from email_deliveries d left join workspaces w on w.id = d.workspace_id where d.id = ${id}`)[0];
  if (!d) return null;
  let content = null;
  if (d.content) {
    try {
      content = JSON.parse(open(d.content));
    } catch {
      content = null;
    }
  }
  return {
    id: d.id, address: d.address, subject: d.subject, kind: d.kind, status: d.status, error: d.error, workspace: d.workspace,
    created_at: d.created_at, updated_at: d.updated_at, content_until: d.content_until,
    text: content?.text ?? null, html: content?.html ?? null,
  };
}

// what the emails said, wiped once kept long enough: their rows stay
export async function wipeContent() {
  const wiped = await db`update email_deliveries set content = null where content is not null and content_until < now() returning id`;
  return { wiped: wiped.length };
}
