// The consumers told before it counts: a key about to expire, the secret of a key rotating, a quota or a budget
// nearly spent — beside the end of the term of a subscription (subscriptions.js, reminderSweep). The team of the
// application is told as of the other events of its subscriptions, in the portal (or the console) and by email, and
// each warning is an event of the workspace, which its webhooks take. Two sweeps, never in the request path; each
// warning claimed in the database before it is sent, so that several instances send it once.
//
//  - keySweep: the keys of the plans whose keys expire (validityDays) or whose secret rotates. The end of a key is
//    the gateway's (validUntil), told the days its plan says before it (keyReminders, as for a term). A secret that
//    rotates: the gateway makes the next one when the grace period starts — told then, the next secret kept beside
//    the current one for its consumer, and told again the day before the grace ends; once it replaced the current
//    one, the product keeps the new secret. The gateway does not say when its grace started: the product counts it
//    from the first time it sees the next secret, so the end it says can be late by the interval of the sweeps.
//  - usageSweep: the subscriptions whose calls the product received since its last run — a quota only fills with
//    calls. Its quotas of calls of the day and of the month as the gateway counts them on its keys, its AI budget as
//    the extension counts it, its quotas of tool calls or of events as the product received them; each share its plan
//    says (usageWarnings) told once a window, the highest of those reached at once.

import { adb, db } from '../db/index.js';
import { audit } from './audit.js';
import { open, seal } from './secrets.js';
import { oto, gatewayView, pacer } from '../otoroshi/client.js';
import { runningDraft } from './subscription-fields.js';
import { normalizeKeyReminders, normalizeUsageWarnings } from './model.js';
import { normalizeOverrides } from './subscription-overrides.js';

const DAY = 86400000;
const HOUR = 3600000;
const MASKED = '********';
const SYSTEM = { via: 'usage-warnings' };
const iso = (ms) => new Date(ms).toISOString();
const msOf = (v) => (v === null || v === undefined || v === '' ? null : typeof v === 'number' ? v : Date.parse(v) || null);

// the plans of the running snapshots, read once a sweep
function planReader() {
  const drafts = new Map();
  return async (sub) => {
    if (!drafts.has(sub.api_id)) drafts.set(sub.api_id, await runningDraft(sub.api_id).catch(() => null));
    const draft = drafts.get(sub.api_id);
    return draft ? { draft, plan: (draft.plans || []).find((p) => p.id === sub.plan_id) || null } : { draft: null, plan: null };
  };
}

async function tell(sub, { kind, values, data, summary }) {
  const { notifyConsumer } = await import('./subscriptions.js');
  // the subscription as it is, for the names its notification says
  const full = (await db`select * from subscriptions where id = ${sub.id}`)[0];
  if (!full) return;
  await notifyConsumer(full, { kind, values, data });
  await audit(SYSTEM, { action: kind, workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary, data: { subscription_id: sub.id, ...data } });
}

// ---------------------------------------------------------------- keys

export async function keySweep({ now = Date.now() } = {}) {
  const rows = await db`select c.*, s.workspace_id, s.api_id, s.plan_id, s.application_id as sub_application_id, s.status as sub_status, s.request
    from credentials c join subscriptions s on s.id = c.subscription_id
    where c.status = 'active' and c.kind in ('apikey', 'client_credentials') and s.status = 'active'`;
  const planOf = planReader();
  const out = { expiring: 0, rotating: 0, rotated: 0 };
  // the keys read in one list, not one by one
  const gw = gatewayView();
  for (const cred of rows) {
    const sub = { id: cred.subscription_id, workspace_id: cred.workspace_id, api_id: cred.api_id, plan_id: cred.plan_id, application_id: cred.sub_application_id, request: cred.request };
    const { plan } = await planOf(sub);
    if (plan?.auth?.kind !== 'apikey') continue;
    const c = plan.auth.config || {};
    const validity = Number(c.validityDays) > 0;
    const rotation = !!c.rotation?.enabled;
    if (!validity && !rotation) continue;
    const key = await gw.getApikey(cred.client_id).catch(() => null);
    if (!key) continue;
    if (validity) out.expiring += await keyExpiring(sub, cred, key, normalizeKeyReminders(c.keyReminders), now);
    if (rotation) {
      const r = await keyRotating(sub, cred, key, Number(c.rotation.graceHours) || 168, now);
      out.rotating += r.told;
      out.rotated += r.rotated;
    }
  }
  return out;
}

// the end of a key, the days its plan says before it: the closest one when several are due at once
async function keyExpiring(sub, cred, key, reminders, now) {
  const end = msOf(key.validUntil);
  if (!end || end <= now) return 0;
  const was = cred.warned?.validity || null;
  const done = was?.for === iso(end) ? was.days || [] : [];
  const due = reminders.filter((d) => !done.includes(d) && end - d * DAY <= now);
  if (!due.length) return 0;
  const next = { for: iso(end), days: [...done, ...due] };
  // claimed against what was read: a jsonb is compared with an object, never with a text
  const claimed = was
    ? await db`update credentials set warned = warned || ${{ validity: next }} where id = ${cred.id} and warned->'validity' = ${was} returning id`
    : await db`update credentials set warned = warned || ${{ validity: next }} where id = ${cred.id} and warned->'validity' is null returning id`;
  if (!claimed.length) return 0;
  const days = Math.max(1, Math.ceil((end - now) / DAY));
  await tell(sub, {
    kind: 'credential.expiring',
    values: { plan: sub.request?.plan_name || 'Subscription', client_id: cred.client_id, date: iso(end), days },
    data: { client_id: cred.client_id, valid_until: iso(end), days },
    summary: `key ${cred.client_id} expires on ${iso(end).slice(0, 10)}: its consumer told`,
  });
  return 1;
}

// a secret that rotates: told when the next one is there, and the day before the grace ends; the new one kept
async function keyRotating(sub, cred, key, graceHours, now) {
  const current = open(cred.client_secret);
  const fresh = key.clientSecret && key.clientSecret !== MASKED ? key.clientSecret : null;
  const next = key.rotation?.nextSecret && key.rotation.nextSecret !== MASKED ? key.rotation.nextSecret : null;
  // the gateway replaced the secret: the product keeps the one that works now
  if (fresh && fresh !== current) {
    const { rotation, ...rest } = cred.warned || {};
    const changed = await db`update credentials set client_secret = ${seal(fresh)}, next_secret = null, rotated_at = now(), warned = ${rest}
      where id = ${cred.id} and client_secret is not distinct from ${cred.client_secret} returning id`;
    if (changed.length)
      await audit(SYSTEM, { action: 'credential.rotated', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `secret of ${cred.client_id} rotated by the gateway: the new one kept`, data: { subscription_id: sub.id, client_id: cred.client_id } });
    return { told: 0, rotated: changed.length };
  }
  if (!next) return { told: 0, rotated: 0 };
  const values = { plan: sub.request?.plan_name || 'Subscription', client_id: cred.client_id };
  // the next secret, seen for the first time: the grace period counted from now
  if (open(cred.next_secret) !== next) {
    const ends = now + graceHours * HOUR;
    const told = ['ready', ...(graceHours <= 24 ? ['eve'] : [])];
    const claimed = await db`update credentials set next_secret = ${seal(next)}, warned = warned || ${{ rotation: { seen_at: iso(now), ends_at: iso(ends), told } }}
      where id = ${cred.id} and next_secret is not distinct from ${cred.next_secret} returning id`;
    if (!claimed.length) return { told: 0, rotated: 0 };
    await tell(sub, {
      kind: 'credential.rotating',
      values: { ...values, stage: 'ready', date: iso(ends), hours: graceHours },
      data: { client_id: cred.client_id, stage: 'ready', ends_at: iso(ends) },
      summary: `the secret of key ${cred.client_id} rotates: the next one is there, the current one works until about ${iso(ends).slice(0, 16)}`,
    });
    return { told: 1, rotated: 0 };
  }
  // the day before the end of the grace
  const r = cred.warned?.rotation;
  if (!r || (r.told || []).includes('eve') || msOf(r.ends_at) - DAY > now) return { told: 0, rotated: 0 };
  const claimed = await db`update credentials set warned = warned || ${{ rotation: { ...r, told: [...(r.told || []), 'eve'] } }}
    where id = ${cred.id} and warned->'rotation' = ${r} returning id`;
  if (!claimed.length) return { told: 0, rotated: 0 };
  await tell(sub, {
    kind: 'credential.rotating',
    values: { ...values, stage: 'eve', date: r.ends_at },
    data: { client_id: cred.client_id, stage: 'eve', ends_at: r.ends_at },
    summary: `the secret of key ${cred.client_id} rotates within a day: its consumer told again`,
  });
  return { told: 1, rotated: 0 };
}

// ---------------------------------------------------------------- quotas and budgets

const startOfDay = (ms) => Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate());
const startOfMonth = (ms) => Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), 1);
const nextMonth = (ms) => Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth() + 1, 1);

// what a subscription may spend and spent, by measure: { id, window, used, limit, resets }
// `pace` spaces the reads of the gateway of a sweep
export async function measuresOf(sub, plan, draft, now = Date.now(), { pace = null } = {}) {
  const out = [];
  const day = { window: iso(startOfDay(now)).slice(0, 10), from: startOfDay(now), resets: startOfDay(now) + DAY };
  const month = { window: iso(startOfMonth(now)).slice(0, 7), from: startOfMonth(now), resets: nextMonth(now) };
  const own = normalizeOverrides(sub.overrides);
  // its quotas of calls, as the gateway counts them on its keys: the key closest to its quota
  const quota = { ...(plan.quota || {}), ...(own.quota || {}) };
  if (quota.daily || quota.monthly) {
    const { countedKeyOf } = await import('./subscriptions.js');
    const creds = await db`select * from credentials where (subscription_id = ${sub.id} and kind <> 'alias' or (shared and application_id = ${sub.application_id})) and status = 'active'`;
    let best = null;
    for (const c of creds) {
      const counted = await countedKeyOf(sub, c).catch(() => null);
      if (!counted) continue;
      await pace?.();
      const q = await oto.apikeyQuotas(counted).catch(() => null);
      if (!q) continue;
      for (const [id, w, used, limit, wanted] of [
        ['calls.day', day, q.currentCallsPerDay, q.authorizedCallsPerDay, quota.daily],
        ['calls.month', month, q.currentCallsPerMonth, q.authorizedCallsPerMonth, quota.monthly],
      ]) {
        if (!wanted || !Number(limit)) continue;
        const m = { id, window: w.window, used: Number(used) || 0, limit: Number(limit), resets: iso(w.resets) };
        const i = (best ||= []).findIndex((x) => x.id === id);
        if (i < 0) best.push(m);
        else if (m.used / m.limit > best[i].used / best[i].limit) best[i] = m;
      }
    }
    out.push(...(best || []));
  }
  // its AI budget, as the extension counts it, in its period
  if (draft.type === 'ai') {
    const { subscriptionBudget } = await import('../otoroshi/ai-budgets.js');
    const b = await subscriptionBudget(sub, { forConsumer: true }).catch(() => null);
    const c = b?.consumption;
    if (c && b.period?.start) {
      for (const [id, line] of [['ai.tokens', c.tokens], ['ai.usd', c.usd]])
        if (line?.allowed) out.push({ id, window: b.period.start, used: line.used, limit: line.allowed, resets: b.period.end || null });
    }
  }
  // its quotas of tool calls, of events, as the product received them
  if (draft.type === 'mcp' || draft.type === 'events') {
    const { typedUsage } = await import('./typed-analytics.js');
    const read = async (from) => (await typedUsage({ workspaceId: sub.workspace_id, apiId: sub.api_id, type: draft.type, subscriptionIds: [sub.id], from: iso(from), to: iso(now) }).catch(() => null))?.totals || {};
    const windows = [['day', day, 'perDay'], ['month', month, 'perMonth']];
    if (draft.type === 'mcp') {
      const limits = { ...(plan.toolsQuota || {}), ...Object.fromEntries(Object.entries(own.toolsQuota || {}).filter(([, v]) => v)) };
      for (const [name, w, k] of windows) if (limits[k]) out.push({ id: `tools.${name}`, window: w.window, used: Number((await read(w.from)).tool_calls) || 0, limit: limits[k], resets: iso(w.resets) });
    } else {
      for (const side of ['published', 'consumed']) {
        const limits = { ...(plan.eventsQuota?.[side] || {}), ...Object.fromEntries(Object.entries(own.eventsQuota?.[side] || {}).filter(([, v]) => v)) };
        for (const [name, w, k] of windows) if (limits[k]) out.push({ id: `events.${side}.${name}`, window: w.window, used: Number((await read(w.from))[side]) || 0, limit: limits[k], resets: iso(w.resets) });
      }
    }
  }
  return out;
}

let lastUsageSweep = null;

// the subscriptions whose calls arrived since the last run (or those given), each measure against its plan's shares
export async function usageSweep({ now = Date.now(), subscriptionIds = null } = {}) {
  const since = lastUsageSweep ?? now - 15 * 60000;
  lastUsageSweep = now;
  const ids = subscriptionIds || (await adb`select distinct subscription_id from calls where at > ${new Date(since)} and subscription_id is not null`).map((r) => r.subscription_id);
  if (!ids.length) return { told: 0, read: 0 };
  const subs = await db`select * from subscriptions where id in ${db(ids)} and status = 'active'`;
  const planOf = planReader();
  // the gateway has no list of the quotas of its keys: one read each, spaced
  const pace = pacer();
  let told = 0;
  for (const sub of subs) {
    const { draft, plan } = await planOf(sub);
    if (!plan) continue;
    const shares = normalizeUsageWarnings(plan.usageWarnings);
    if (!shares.length) continue;
    for (const m of await measuresOf(sub, plan, draft, now, { pace })) {
      const percent = (m.used / m.limit) * 100;
      const key = `${m.id}:${m.window}`;
      const current = (await db`select usage_warnings from subscriptions where id = ${sub.id}`)[0]?.usage_warnings || {};
      const done = current[key] || [];
      const reached = shares.filter((s) => percent >= s && !done.includes(s));
      if (!reached.length) continue;
      // the other windows of this measure are past: forgotten
      const kept = Object.fromEntries(Object.entries(current).filter(([k]) => !k.startsWith(`${m.id}:`)));
      const claimed = await db`update subscriptions set usage_warnings = ${{ ...kept, [key]: [...done, ...reached] }}
        where id = ${sub.id} and usage_warnings = ${current} returning id`;
      if (!claimed.length) continue;
      const share = Math.max(...reached);
      await tell(sub, {
        kind: 'subscription.quota',
        values: { plan: sub.request?.plan_name || plan.name, measure: m.id, used: m.used, limit: m.limit, percent: share, date: m.resets },
        data: { measure: m.id, window: m.window, used: m.used, limit: m.limit, percent: share, resets_at: m.resets },
        summary: `${m.id} of the subscription at ${share} % (${m.used} of ${m.limit}): its consumer told`,
      });
      told++;
    }
  }
  return { told, read: subs.length };
}
