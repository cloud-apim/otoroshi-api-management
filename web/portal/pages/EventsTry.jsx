// The channels of an event broker proxy tried with one of the consumer's subscriptions, through the
// gateway: an event published, the events of a channel listened to for a few seconds — what is
// published meanwhile, from here or elsewhere, comes in.
import React, { useState } from 'react';
import { Badge, Callout, Code, Icon } from '../../shared/ui.jsx';
import { useI18n } from '../i18n.jsx';
import { TryWith, gatewayCall, relativeTo, useTryWith } from './TryWith.jsx';

const lines = (text) =>
  String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return l;
      }
    });

export function EventsTry({ a }) {
  const { t } = useI18n();
  const tryWith = useTryWith(a);
  const channels = (a.endpoints || []).filter((e) => e.kind === 'events').flatMap((e) => e.channels.map((c) => ({ ...c, url: e.url, key: `${e.url} ${c.name}` })));
  const [key, setKey] = useState(channels[0]?.key || '');
  const channel = channels.find((c) => c.key === key) || channels[0];
  const [payload, setPayload] = useState('{\n  "hello": "world"\n}');
  const [published, setPublished] = useState(null);
  const [listening, setListening] = useState(false);
  const [seconds, setSeconds] = useState(10);
  const [received, setReceived] = useState(null);
  if (!channel) return null;
  const path = `${relativeTo(a, channel.url).replace(/\/$/, '')}/channels/${channel.name}/events`;

  const publish = async () => {
    setPublished({ busy: true });
    try {
      const res = await gatewayCall(a, tryWith.chosen, { method: 'POST', path, headers: { 'content-type': 'application/json' }, body: payload });
      setPublished({ status: res.status, durationMs: res.durationMs, results: lines(res.body) });
    } catch (e) {
      setPublished({ error: e.message });
    }
  };
  const listen = async () => {
    setListening(true);
    setReceived(null);
    try {
      const res = await gatewayCall(a, tryWith.chosen, { method: 'GET', path, headers: { accept: 'application/x-ndjson' }, max_ms: seconds * 1000 });
      setReceived({ status: res.status, events: res.status === 200 ? lines(res.body) : [], body: res.status === 200 ? null : res.body });
    } catch (e) {
      setReceived({ error: e.message });
    }
    setListening(false);
  };
  const can = (op) => channel.operations.includes(op);

  return (
    <div className="col gap-16">
      <TryWith a={a} tab="events" state={tryWith} help={t('events.with.help')} />
      <div className="card">
        <div className="card-head">
          <h3 className="grow">{t('events.try')}</h3>
          {channels.length > 1 && (
            <select className="select" style={{ width: 'auto' }} value={key} onChange={(e) => setKey(e.target.value)} aria-label={t('events.channel')}>
              {channels.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="card-body col gap-16">
          <div className="row gap-6 small">
            <code className="grow">{`${channel.url}/channels/${channel.name}/events`}</code>
            {channel.operations.map((o) => (
              <Badge key={o}>{t(`events.op.${o}`)}</Badge>
            ))}
          </div>
          {can('publish') && (
            <div className="col gap-8">
              <label className="label" htmlFor="events-payload">
                {t('events.payload')}
              </label>
              <textarea id="events-payload" className="textarea mono" rows={5} value={payload} onChange={(e) => setPayload(e.target.value)} />
              <div className="row gap-8">
                <button className="btn primary sm" onClick={publish} disabled={published?.busy}>
                  <Icon name="upload" /> {t('events.publish')}
                </button>
                {published?.status && (
                  <span className="small muted">
                    <Badge kind={published.status === 200 ? 'positive' : 'negative'}>{published.status}</Badge> {published.durationMs} ms
                  </span>
                )}
              </div>
              {published?.error && <Callout kind="negative">{published.error}</Callout>}
              {published?.results && <Code lang="json">{published.results.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}</Code>}
            </div>
          )}
          {can('subscribe') && (
            <div className="col gap-8">
              <div className="row gap-8">
                <button className="btn sm" onClick={listen} disabled={listening}>
                  <Icon name="download" /> {listening ? t('events.listening', { n: seconds }) : t('events.listen')}
                </button>
                <select className="select" style={{ width: 'auto' }} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={listening} aria-label={t('events.duration')}>
                  {[5, 10, 20].map((n) => (
                    <option key={n} value={n}>
                      {t('events.seconds', { n })}
                    </option>
                  ))}
                </select>
                {listening && <span className="spinner" />}
              </div>
              <p className="muted small">{t('events.listen.help')}</p>
              {received?.error && <Callout kind="negative">{received.error}</Callout>}
              {received && !received.error && received.status !== 200 && <Callout kind="negative">{`${received.status} ${String(received.body || '').slice(0, 300)}`}</Callout>}
              {received?.events && (received.events.length ? <Code lang="json">{received.events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e, null, 2))).join('\n')}</Code> : <p className="muted small">{t('events.nothing')}</p>)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
