// What the portal shows of an API beside its pages: its name and its description in each language of the portal,
// and an image of its own. One text alone is the text of every language.
import React, { useRef, useState } from 'react';
import { Icon, Input, Seg, TextArea, useToast } from '../../../shared/ui.jsx';
import { tr } from '../../../shared/i18n.jsx';
import { useWs } from '../../context.jsx';

// the languages of the portal of the workspace, its default one first
export function usePortalLanguages() {
  const { ws } = useWs();
  const langs = ws?.portal?.languages?.length ? ws.portal.languages : ['en'];
  const def = langs.includes(ws?.portal?.defaultLanguage) ? ws.portal.defaultLanguage : langs[0];
  return [def, ...langs.filter((l) => l !== def)];
}

// a text, or texts by language: the text of the default language, or the first
export function refText(v, def = 'en') {
  if (!v || typeof v !== 'object') return v || '';
  return v[def] || Object.values(v).find(Boolean) || '';
}

// what the api row holds, as the form edits it: the texts by language when it has them, else the text
export const textsOf = (api, k) => (Object.keys(api?.translations?.[k] || {}).length ? api.translations[k] : api?.[k] || '');

export function TextByLanguage({ value, onChange, multiline = false, disabled, label }) {
  const langs = usePortalLanguages();
  const def = langs[0];
  const [lang, setLang] = useState(def);
  const map = typeof value === 'string' ? (value ? { [def]: value } : {}) : { ...(value || {}) };
  const set = (v) => {
    const next = { ...map };
    if (v) next[lang] = v;
    else delete next[lang];
    const keys = Object.keys(next);
    // one text alone is the text of every language
    onChange(keys.length === 0 ? '' : keys.length === 1 ? next[keys[0]] : next);
  };
  const shown = map[lang] ?? (Object.keys(map).length === 1 && lang === def ? Object.values(map)[0] : '');
  const fallback = refText(map, def);
  const props = {
    value: shown || '',
    onChange: set,
    disabled,
    'aria-label': `${label} (${lang})`,
    placeholder: lang !== def || !shown ? fallback : '',
  };
  return (
    <div className="col gap-6">
      {langs.length > 1 && (
        <div className="row">
          <Seg value={lang} onChange={setLang} options={langs.map((l) => ({ value: l, label: `${l.toUpperCase()}${map[l] ? '' : ' ·'}` }))} />
          <span className="faint small">{tr('one text alone is shown in every language')}</span>
        </div>
      )}
      {multiline ? <TextArea {...props} rows={3} /> : <Input {...props} />}
    </div>
  );
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml'];

// an image of its own: uploaded, or an https url; shown on its card and at the head of its page
export function ApiImageField({ value, onChange, disabled }) {
  const { ws } = useWs();
  const toast = useToast();
  const input = useRef(null);
  const base = String(ws?.portal_url || '').replace(/\/$/, '');
  const src = value?.data ? `data:${value.contentType};base64,${value.data}` : value?.url ? value.url : value?.hash && base ? `${base}/_design/assets/${value.hash}` : '';
  const pick = (file) => {
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) return toast(tr('an image: png, jpg, gif, webp, avif or svg'), 'error');
    if (file.size > 1024 * 1024) return toast(tr('an image of 1 MB at most'), 'error');
    const reader = new FileReader();
    reader.onload = () => onChange({ name: file.name, contentType: file.type, data: String(reader.result).split(',')[1] });
    reader.readAsDataURL(file);
  };
  return (
    <div className="row" style={{ alignItems: 'flex-start' }}>
      {src ? <img className="asset-thumb" src={src} alt="" /> : <span className="asset-thumb" aria-hidden="true" />}
      <div className="col gap-6 grow" style={{ minWidth: 0 }}>
        <div className="row">
          <input ref={input} type="file" accept={IMAGE_TYPES.join(',')} hidden onChange={(e) => pick(e.target.files?.[0])} />
          <button type="button" className="btn sm" disabled={disabled} onClick={() => input.current?.click()}>
            <Icon name="upload" /> {value?.hash || value?.data ? tr('Another image') : tr('Upload an image')}
          </button>
          {value && (
            <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => onChange(null)}>
              <Icon name="trash" /> {tr('Remove')}
            </button>
          )}
          {value?.data && <span className="faint small">{tr('{0}, sent on save', [value.name || tr('the image')])}</span>}
        </div>
        {!(value?.hash || value?.data) && (
          <Input value={value?.url || ''} onChange={(v) => onChange(v.trim() ? { url: v.trim() } : null)} mono placeholder="https://…" disabled={disabled} aria-label={tr('the image of the api: its url')} />
        )}
      </div>
    </div>
  );
}
