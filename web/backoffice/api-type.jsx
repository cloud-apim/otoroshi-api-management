// The type of an api in the console: a badge where it is not plain HTTP, and the choice when it is
// created — the types the gateway cannot serve said, and not offered.
import React from 'react';
import { Badge, Icon } from '../shared/ui.jsx';
import { tr } from '../shared/i18n.jsx';
import { API_TYPE_IDS, API_TYPE_META } from '../shared/api-types.js';

export function TypeBadge({ type, always = false }) {
  const t = API_TYPE_META[type] || API_TYPE_META.http;
  if (!always && (!type || type === 'http')) return null;
  return (
    <Badge kind="info" title={tr(t.hint)}>
      <Icon name={t.icon} size={12} /> {tr(t.label)}
    </Badge>
  );
}

// types: what the gateway serves (GET /gateway/api-types), null while it is read
export function TypeChoice({ value, onChange, types }) {
  return (
    <div className="type-choices" role="radiogroup" aria-label={tr('Type of API')}>
      {API_TYPE_IDS.map((id) => {
        const t = API_TYPE_META[id];
        const served = types?.find((x) => x.type === id);
        const missing = served && served.available === false;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value === id}
            className={`type-choice ${value === id ? 'on' : ''}`}
            disabled={missing}
            onClick={() => onChange(id)}
          >
            <div className="row gap-8">
              <Icon name={t.icon} />
              <span className="bold">{tr(t.label)}</span>
            </div>
            <div className="faint tiny" style={{ marginTop: 4 }}>{missing ? tr('the gateway has no {0}', [served.extension]) : tr(t.hint)}</div>
          </button>
        );
      })}
    </div>
  );
}
