// The secrets of a workspace export. The product keeps them sealed with the key of its installation,
// which no other installation has: an export carries them only when a passphrase is given, sealed with a
// key derived from it (scrypt, then AES-256-GCM) — never in clear. Without one, each secret is left out,
// marked `{ "$secret": "omitted" }`: an import into the same installation keeps the value it has, an
// import elsewhere leaves it empty.
//
//   "secrets": { "kdf": "scrypt", "N": 32768, "r": 8, "p": 1, "salt": "…", "check": "…" }   the envelope
//   { "$secret": "<base64url(iv | tag | ciphertext)>" }                                       a secret
//
// A vault reference (`${vault://…}`) is not a secret: it travels as it is.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { badRequest } from '../http/router.js';

const PARAMS = { N: 32768, r: 8, p: 1 };
const CHECK = 'otoroshi-apim.io/WorkspaceExport';
export const OMITTED = 'omitted';
export const MIN_PASSPHRASE = 12;

const isVaultRef = (v) => typeof v === 'string' && /^\$\{vault:\/\/.+\}$/.test(v.trim());
// whether a value is worth hiding: something, not a vault reference
export const isSecretValue = (v) => typeof v === 'string' && v !== '' && !isVaultRef(v);
export const isMarked = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.$secret === 'string' && Object.keys(v).length === 1;

const derive = (passphrase, salt, p = PARAMS) => scryptSync(String(passphrase), salt, 32, { N: p.N, r: p.r, p: p.p, maxmem: 128 * p.N * p.r * 2 });

function encrypt(key, text) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64url');
}

function decrypt(key, payload) {
  const buf = Buffer.from(payload, 'base64url');
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

// what an export does with a secret: seals it with the passphrase, or leaves it out
export function exportSealer(passphrase) {
  if (passphrase === undefined || passphrase === null || passphrase === '') {
    return { envelope: null, hide: (v) => (isSecretValue(v) ? { $secret: OMITTED } : v) };
  }
  if (String(passphrase).length < MIN_PASSPHRASE) throw badRequest(`the passphrase of an export is ${MIN_PASSPHRASE} characters at least`);
  const salt = randomBytes(16);
  const key = derive(passphrase, salt);
  return {
    envelope: { kdf: 'scrypt', ...PARAMS, salt: salt.toString('base64url'), check: encrypt(key, CHECK) },
    hide: (v) => (isSecretValue(v) ? { $secret: encrypt(key, v) } : v),
  };
}

// what an import does with a secret: opens it with the passphrase of the export; one left out takes the
// value the installation has (`kept`), or nothing
export function importOpener(envelope, passphrase) {
  let key = null;
  if (envelope) {
    if (!passphrase) throw badRequest('this export carries its secrets, sealed with a passphrase: give it to import them');
    try {
      key = derive(passphrase, Buffer.from(envelope.salt, 'base64url'), envelope);
      if (decrypt(key, envelope.check) !== CHECK) throw new Error('mismatch');
    } catch (e) {
      throw badRequest('the passphrase does not open the secrets of this export');
    }
  }
  return (v, kept = '') => {
    if (!isMarked(v)) return v;
    if (v.$secret === OMITTED) return kept ?? '';
    if (!key) throw badRequest('this export carries a sealed secret but no envelope: it was changed by hand');
    return decrypt(key, v.$secret);
  };
}

// the values of a map (headers), each hidden or revealed
export const mapValues = (obj, fn) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k, fn(v, k)]));

// the fields of a free document (a shared entity) that look like a secret — the same rule as the editor
// of the console: a key that says secret, password, private key, token or api key
const SECRET_KEY = /secret|password|private_?key|token|apikey/i;
export function mapSecretFields(value, fn, keptValue = undefined) {
  if (Array.isArray(value)) return value.map((x, i) => mapSecretFields(x, fn, Array.isArray(keptValue) ? keptValue[i] : undefined));
  if (!value || typeof value !== 'object' || isMarked(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      const kept = keptValue && typeof keptValue === 'object' ? keptValue[k] : undefined;
      if (SECRET_KEY.test(k) && (typeof v === 'string' || isMarked(v))) return [k, fn(v, kept)];
      return [k, mapSecretFields(v, fn, kept)];
    })
  );
}
