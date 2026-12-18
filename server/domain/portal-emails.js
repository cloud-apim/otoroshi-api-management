// The emails of a portal, set in its design: the ones that go to its consumers — its notifications, signing
// up, a password to reset, an invitation to a team. The layout around each of them — the logo and the accent
// colour of the theme of the portal, a footer of its own —, and, kind by kind and language by language, their
// subject and their text, written in Markdoc as the templates of the portal: Markdown, the values of the kind
// as variables (`{% $plan %}`, `{% $link %}`), a `{% button href=$link %}Open{% /button %}` for a link to
// follow. What a design does not set is the product's text, in the language of the reader (notification-
// texts.js, accounts.js), in the layout of the portal. Versioned and published with the design, carried by
// its folder (portal.yaml).
//
// The emails of the console, to the producers, stay the product's.

import Markdoc from '@markdoc/markdoc';
import { badRequest } from '../http/router.js';
import { EMAIL_KINDS } from './email.js';
import { EMAIL_WORDS, langOf, writeNotification } from './notification-texts.js';

// the kinds of email a portal sets: the notifications of the portal, and the emails of the accounts
// the emails of a portal that are no notification: its accounts, and the request an external validator decides
export const ACCOUNT_KINDS = ['account.verify', 'account.exists', 'account.reset', 'account.invite', 'validation.ask', 'membership.ask'];
export const PORTAL_EMAIL_KINDS = () => [...EMAIL_KINDS.portal, ...ACCOUNT_KINDS];
const LIMITS = { subject: 300, body: 20000, footer: 4000 };

// sample values, for a preview
const SAMPLES = {
  application: 'Shop backend',
  requester: 'Ann Smith',
  step: 'Legal',
  next: 'the team of the API',
  error: 'CRM answered 503',
  plan: 'Gold',
  api: 'Books 1.0.0',
  status: 'active',
  message: 'Welcome aboard: your key is ready.',
  note: 'Offered for the launch.',
  usage: 'A shop that sells books.',
  date: '2027-01-31T00:00:00Z',
  days: 7,
  renewable: true,
  opens_at: null,
  late: false,
  to_plan: 'Gold',
  from_plan: 'Silver',
  reasons: ['a higher rate limit'],
  by: 'Ann',
  title: 'Search by author, from June',
  excerpt: 'The /books resource takes an author parameter from June 2.',
  conversation: 'A filter by year of publication?',
  person: 'Ann',
  email: 'ann@example.com',
  workspace: 'Weather Co',
  team: 'Acme',
  here: true,
  from: 'Ann',
  to: 'Acme',
  never: false,
  retry_at: '2027-01-07T00:00:00Z',
  link: 'https://portal.example.com/apps/app_01',
  second_link: 'https://portal.example.com/forgot-password',
  portal: 'Weather Co developers',
};

// the variables an account email reads; a notification, the ones its text reads, its link and its portal
const ACCOUNT_VARIABLES = {
  'account.verify': ['link', 'portal'],
  'account.exists': ['link', 'second_link', 'portal'],
  'account.reset': ['link', 'portal'],
  'account.invite': ['link', 'portal', 'team', 'by', 'days'],
  'validation.ask': ['link', 'portal', 'api', 'plan', 'application', 'team', 'requester', 'step', 'days'],
  'membership.ask': ['link', 'portal', 'person', 'email', 'step', 'days'],
};
export function variablesOf(kind) {
  if (ACCOUNT_VARIABLES[kind]) return ACCOUNT_VARIABLES[kind];
  const read = new Set();
  const spy = new Proxy({}, { get: (_, k) => (typeof k === 'string' ? (read.add(k), SAMPLES[k]) : undefined) });
  writeNotification(kind, spy, 'en');
  writeNotification(kind, { ...SAMPLES, status: 'pending_payment', by: 'consumer', here: false, date: null, never: true }, 'en');
  return [...read, 'link', 'portal'].filter((v, i, a) => a.indexOf(v) === i);
}
export const samplesOf = (kind) => Object.fromEntries(variablesOf(kind).map((v) => [v, SAMPLES[v] ?? '']));

// the tags of an email: a button, for a link to follow
const BUTTON = (accent) => ({
  render: 'a',
  attributes: { href: { type: String, required: true } },
  transform(node, config) {
    const attrs = node.transformAttributes(config);
    return new Markdoc.Tag('a', { href: attrs.href, style: `background:${accent};color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block` }, node.transformChildren(config));
  },
});
const tagsOf = (accent = '#0061bd') => ({ button: { ...BUTTON(accent), children: ['inline', 'text'] } });

// what is wrong with a text of an email: Markdoc that does not hold, a tag it does not know
export function emailProblems(source, what) {
  const errors = Markdoc.validate(Markdoc.parse(String(source || '')), { tags: tagsOf() }).filter((e) => e.error?.level === 'error' || e.error?.level === 'critical');
  return errors.map((e) => `${what}: ${e.error.message}`);
}

// the emails of a design, completed and checked
export function normalizeEmails(input) {
  const e = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const footerIn = e.layout?.footer && typeof e.layout.footer === 'object' ? e.layout.footer : {};
  const footer = {};
  for (const [lang, text] of Object.entries(footerIn)) {
    if (!/^[a-z]{2}(-[a-z0-9]+)?$/i.test(lang) || typeof text !== 'string' || !text.trim()) continue;
    if (text.length > LIMITS.footer) throw badRequest(`the footer of the emails (${lang}) has ${LIMITS.footer} characters at most`);
    const problems = emailProblems(text, `the footer of the emails (${lang})`);
    if (problems.length) throw badRequest(problems.join('; '));
    footer[lang.toLowerCase()] = text.trim();
  }
  const kinds = {};
  const known = PORTAL_EMAIL_KINDS();
  for (const [kind, byLang] of Object.entries(e.kinds && typeof e.kinds === 'object' ? e.kinds : {})) {
    if (!known.includes(kind)) throw badRequest(`${kind} is not an email of the portal: ${known.join(', ')}`);
    for (const [lang, t] of Object.entries(byLang && typeof byLang === 'object' ? byLang : {})) {
      if (!/^[a-z]{2}(-[a-z0-9]+)?$/i.test(lang) || !t || typeof t !== 'object') continue;
      const subject = String(t.subject || '').trim();
      const body = String(t.body || '').trim();
      if (!subject && !body) continue;
      if (!subject || !body) throw badRequest(`the email ${kind} (${lang}) has a subject and a text, or neither`);
      if (subject.length > LIMITS.subject) throw badRequest(`the subject of the email ${kind} (${lang}) has ${LIMITS.subject} characters at most`);
      if (body.length > LIMITS.body) throw badRequest(`the text of the email ${kind} (${lang}) has ${LIMITS.body / 1000} K characters at most`);
      const problems = [...emailProblems(subject, `the subject of the email ${kind} (${lang})`), ...emailProblems(body, `the text of the email ${kind} (${lang})`)];
      if (problems.length) throw badRequest(problems.join('; '));
      kinds[kind] = { ...(kinds[kind] || {}), [lang.toLowerCase()]: { subject, body } };
    }
  }
  return { layout: { footer }, kinds };
}

// ---------------------------------------------------------------- the text by default

// the product's text of a kind in a language, as Markdoc: what a design starts from
const placeholders = (kind) => Object.fromEntries(variablesOf(kind).map((v) => [v, `{% $${v} %}`]));
export function defaultText(kind, lang, accountTexts = null) {
  if (ACCOUNT_KINDS.includes(kind)) {
    const t = accountTexts?.(lang, kind);
    if (!t) return { subject: '', body: '' };
    return { subject: t.subject, body: [...t.lines, `{% button href=$link %}${t.action}{% /button %}`].join('\n\n') };
  }
  const w = writeNotification(kind, placeholders(kind), lang) || { title: kind, body: '' };
  const words = EMAIL_WORDS[langOf(lang)];
  return { subject: w.title, body: [w.body, `{% button href=$link %}${words.open}{% /button %}`].filter(Boolean).join('\n\n') };
}

// the name of a portal in its emails: the title of its published design, in the language of the reader — the
// name of its workspace before any design is published
export function portalNameOf(published, ws, lang) {
  const title = published?.number > 0 ? published.design?.texts?.title : null;
  return title?.[langOf(lang)] || title?.en || ws.name;
}

// ---------------------------------------------------------------- the email, written

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const asText = (v) => (Array.isArray(v) ? v.join(', ') : v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : v);
const variables = (values) => Object.fromEntries(Object.entries(values || {}).map(([k, v]) => [k, asText(v)]));

function markdocHtml(source, values, accent) {
  const content = Markdoc.transform(Markdoc.parse(String(source || '')), { variables: variables(values), tags: tagsOf(accent) });
  return Markdoc.renderers.html(content).replace(/^<article>|<\/article>$/g, '');
}

// a text of an email from its html: its paragraphs, its links with their address
export function htmlText(html) {
  return String(html || '')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, (_, href, label) => `${label.replace(/<[^>]+>/g, '')}: ${href}`)
    .replace(/<(br|\/p|\/h[1-6]|\/li|\/div)>/gi, '\n')
    .replace(/<li>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// where the logo of a design is read by a mail client: the portal serves its assets
function logoUrl(design, base) {
  const logo = design?.theme?.logo;
  if (!logo) return null;
  if (/^https?:\/\//i.test(logo)) return logo;
  const hash = design.assets?.[logo];
  return hash && base ? `${base}/_design/assets/${hash}` : null;
}

// An email of a portal, written: the text the design sets for its kind in that language — or the product's —,
// its values as variables, in the layout of the portal: its logo and its name, its accent colour, its footer.
// `fallback` is the product's text as written ({ subject, body as Markdoc }); `footer` the product's footer
export function writePortalEmail({ design, base, portalName, kind, lang, values, fallback, footer }) {
  const l = langOf(lang);
  const set = design?.emails?.kinds?.[kind]?.[l];
  const accent = design?.theme?.accent || '#0061bd';
  const vars = { ...values, portal: portalName };
  const subject = htmlText(markdocHtml(set ? set.subject : fallback.subject, vars, accent));
  const bodyHtml = markdocHtml(set ? set.body : fallback.body, vars, accent);
  const footerSource = design?.emails?.layout?.footer?.[l] || design?.emails?.layout?.footer?.en || footer;
  const footerHtml = markdocHtml(footerSource, vars, accent);
  const logo = logoUrl(design, base);
  const head = `<div style="display:flex;align-items:center;gap:10px;margin:0 0 20px">${logo ? `<img src="${escapeHtml(logo)}" alt="" height="32" style="height:32px;width:auto">` : ''}<span style="font-weight:600;font-size:15px">${escapeHtml(portalName)}</span></div>`;
  const html = `<div style="background:#f5f6f8;padding:24px 12px"><div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:10px;padding:24px;font-family:system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.5;color:#1a1d21">
${head}<div style="border-top:3px solid ${escapeHtml(accent)};padding-top:16px">
<p style="font-size:17px;font-weight:600;margin:0 0 12px">${escapeHtml(subject)}</p>
${bodyHtml.replace(/<p>/g, '<p style="margin:0 0 12px">').replace(/<a href="([^"]*)">/g, `<a href="$1" style="color:${escapeHtml(accent)}">`)}
</div>
<div style="font-size:12px;color:#6b7280;margin:20px 0 0">${footerHtml.replace(/<p>/g, '<p style="margin:0 0 6px">')}</div>
</div></div>`;
  const text = [subject, htmlText(bodyHtml), `—\n${htmlText(footerHtml)}`].filter(Boolean).join('\n\n');
  return { subject, html, text, customized: !!set };
}
