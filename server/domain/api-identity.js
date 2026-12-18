// What the portal shows of an API beside its pages: its name and its description, in each language, and an image of
// its own. Set by its team, published with the version (in the snapshot), never projected on the gateway.
//
// The name and the description are written like the titles of the pages: a text, or a text per language. One text
// alone is the text of every language. The columns name and description hold the reference — the text of the default
// language of the portal, or the first given —, what the console, the gateway, the search and the emails use; the
// column translations keeps the texts by language when there are several.

import { createHash } from 'node:crypto';
import { db } from '../db/index.js';
import { badRequest } from '../http/router.js';

const LANG = /^[a-z]{2}(-[A-Za-z]{2})?$/;
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

// a text, or texts by language, to the reference and the texts by language (none when one text says it all)
export function splitText(value, defaultLang = 'en', what = 'the text') {
  if (value === undefined || value === null) return { text: '', byLang: {} };
  if (typeof value === 'string') return { text: value.trim(), byLang: {} };
  if (!isObject(value)) throw badRequest(`${what} is a text, or a text per language`);
  const byLang = {};
  for (const [lang, t] of Object.entries(value)) {
    if (!LANG.test(lang)) throw badRequest(`${what}: ${lang} is not a language`);
    if (typeof t !== 'string') throw badRequest(`${what} (${lang}) is a text`);
    if (t.trim()) byLang[lang] = t.trim();
  }
  const langs = Object.keys(byLang);
  const text = byLang[defaultLang] ?? byLang.en ?? byLang[langs[0]] ?? '';
  return { text, byLang: langs.length > 1 ? byLang : {} };
}

// the default language of the portal of a workspace: the language of the reference texts
export async function portalLanguage(workspaceId) {
  return (await db`select portal->>'defaultLanguage' as lang from workspaces where id = ${workspaceId}`)[0]?.lang || 'en';
}

// the name and the description of an api row as a document writes them: the texts by language, or the text
export function identityTexts(row) {
  const t = row?.translations || {};
  return {
    name: Object.keys(t.name || {}).length ? t.name : row?.name,
    description: Object.keys(t.description || {}).length ? t.description : row?.description || '',
  };
}

// the translations kept, when there are some
export const hasTranslations = (t) => !!t && (Object.keys(t.name || {}).length > 0 || Object.keys(t.description || {}).length > 0);

// ---------------------------------------------------------------- the image

export const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml' };
export const MAX_IMAGE = 1024 * 1024;
const QUOTA = 20 * 1024 * 1024;

// an image given — an url of the web, an image already kept (its digest), or its bytes (base64) — to what the api keeps:
// { url } or { hash, contentType }; nothing, no image. Its bytes go with the files of the portal of the workspace,
// served by their digest
export async function normalizeImage(workspaceId, v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const url = typeof v === 'string' ? v : isObject(v) && typeof v.url === 'string' ? v.url : null;
  if (url !== null) {
    const s = url.trim();
    if (!s) return null;
    if (!/^https:\/\/[^\s"'<>]+$/i.test(s) || s.length > 2000) throw badRequest('the image of an api is an https url, or an image uploaded (png, jpg, gif, webp, avif, svg)', { path: 'image' });
    return { url: s };
  }
  if (!isObject(v)) throw badRequest('the image of an api is an https url, or an image uploaded', { path: 'image' });
  if (v.data) {
    const name = String(v.path || v.name || v.file || '');
    const byName = IMAGE_TYPES[name.split('.').pop().toLowerCase()];
    const type = v.contentType || byName;
    if (!Object.values(IMAGE_TYPES).includes(type)) throw badRequest(`the image of an api is a png, jpg, gif, webp, avif or svg — not ${type || name || 'this file'}`, { path: 'image' });
    const bytes = Buffer.from(String(v.data), 'base64');
    if (!bytes.length) throw badRequest('the image of the api is empty', { path: 'image' });
    if (bytes.length > MAX_IMAGE) throw badRequest(`the image of an api is ${MAX_IMAGE / 1024} KB at most`, { path: 'image' });
    const hash = createHash('sha256').update(bytes).digest('hex');
    const known = (await db`select 1 from portal_assets where workspace_id = ${workspaceId} and hash = ${hash}`).length > 0;
    if (!known) {
      const [{ used }] = await db`select coalesce(sum(size), 0)::int as used from portal_assets where workspace_id = ${workspaceId}`;
      if (used + bytes.length > QUOTA) throw badRequest(`the files of a portal, the images of its apis with them, are ${QUOTA / 1024 / 1024} MB at most`, { path: 'image' });
      await db`insert into portal_assets (workspace_id, hash, content_type, size, data) values (${workspaceId}, ${hash}, ${type}, ${bytes.length}, ${bytes})
        on conflict (workspace_id, hash) do nothing`;
    }
    return { hash, contentType: type };
  }
  if (typeof v.hash === 'string') {
    const row = (await db`select content_type from portal_assets where workspace_id = ${workspaceId} and hash = ${v.hash}`)[0];
    if (!row) throw badRequest(`the image of the api (${v.hash.slice(0, 12)}…) is not uploaded in this workspace: give its bytes, or a file beside the document`, { path: 'image' });
    if (!Object.values(IMAGE_TYPES).includes(row.content_type)) throw badRequest('the image of an api is an image', { path: 'image' });
    return { hash: v.hash, contentType: row.content_type };
  }
  throw badRequest('the image of an api is an https url, or an image uploaded', { path: 'image' });
}

// where the portal finds it: an url of the web, or a file of the portal (relative to its base)
export const imageUrl = (image) => (image?.url ? image.url : image?.hash ? `_design/assets/${image.hash}` : null);

// a text and an image as two documents compare them: one text alone is the text, an image is its url or its digest
export function comparableText(v) {
  if (!isObject(v)) return String(v ?? '').trim();
  const byLang = Object.fromEntries(Object.entries(v).filter(([, t]) => typeof t === 'string' && t.trim()).map(([l, t]) => [l, t.trim()]));
  const values = Object.values(byLang);
  return values.length === 1 ? values[0] : values.length ? byLang : '';
}
export function comparableImage(v) {
  if (!v) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (v.url) return v.url;
  if (v.hash) return v.hash;
  if (v.data) return createHash('sha256').update(Buffer.from(String(v.data), 'base64')).digest('hex');
  return null;
}
