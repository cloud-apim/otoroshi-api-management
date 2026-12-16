// The top-ups an AI budget offers each subscription in a period: how many may be given — none, by
// default —, and what each adds to what it may spend until the period ends, in tokens or in dollars. Given
// from the subscription, by who manages its API.
import React from 'react';
import { NumberInput } from '../../../shared/ui.jsx';
import { tr } from '../../../shared/i18n.jsx';

const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

export function TopUpsEditor({ value, onChange }) {
  const t = { max: 0, tokens: null, usd: null, ...(value || {}) };
  const set = (patch) => onChange({ ...t, ...patch });
  return (
    <div className="col gap-4">
      <div className="row gap-8 wrap">
        <label className="col gap-4 small" style={{ width: 150 }}>
          <span className="faint">{tr('Top-ups a period')}</span>
          <NumberInput value={t.max || ''} placeholder={tr('none')} onChange={(v) => set({ max: Math.max(0, Math.floor(num(v) || 0)) })} />
        </label>
        {t.max > 0 && (
          <>
            <label className="col gap-4 small" style={{ width: 140 }}>
              <span className="faint">{tr('Tokens each')}</span>
              <NumberInput value={t.tokens ?? ''} onChange={(v) => set({ tokens: num(v) })} />
            </label>
            <label className="col gap-4 small" style={{ width: 120 }}>
              <span className="faint">{tr('Dollars each')}</span>
              <NumberInput value={t.usd ?? ''} onChange={(v) => set({ usd: num(v) })} step="0.01" />
            </label>
          </>
        )}
      </div>
      <div className="hint">{tr('given to a subscription from its panel, by who manages the API: each one adds to what it may spend until the period ends')}</div>
    </div>
  );
}

// a line: what the top-ups of a budget are
export function topUpsLine(t) {
  if (!t?.max) return null;
  const each = [t.tokens ? tr('{0} tokens', [Number(t.tokens).toLocaleString()]) : null, t.usd ? `$${t.usd}` : null].filter(Boolean).join(' · ');
  return t.max === 1 ? tr('one top-up a period, of {0}', [each]) : tr('{0} top-ups a period, of {1} each', [t.max, each]);
}
