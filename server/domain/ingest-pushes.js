// The pushes of the gateway to the ingester: the last one of each outcome — stored, refused (its token),
// unreadable, failed —, when, how many events, and why. What tells an operator whether the gateway
// sends its events at all, and what goes wrong when it does not. The data exporter of Otoroshi pushes a
// batch when it has events: no traffic, no push.
//
// The ingester answers the gateway first: each instance writes an outcome at most every few seconds,
// without waiting for the write.

import { db } from '../db/index.js';

const EVERY = 5000;
const written = new Map();

export function recordPush(outcome, detail = {}) {
  const now = Date.now();
  if (now - (written.get(outcome) || 0) < EVERY) return;
  written.set(outcome, now);
  const entry = { at: new Date(now).toISOString(), ...detail };
  db`insert into settings (key, value) values ('ingest.pushes', ${{ [outcome]: entry }})
    on conflict (key) do update set value = settings.value || excluded.value`.catch(() => {});
}

// the last push of each outcome; `last` the most recent of them all
export async function lastPushes() {
  const v = (await db`select value from settings where key = 'ingest.pushes'`)[0]?.value || {};
  const last = Object.entries(v).sort(([, a], [, b]) => new Date(b.at) - new Date(a.at))[0];
  return { ...v, last: last ? { outcome: last[0], ...last[1] } : null };
}

// for a test: write every outcome again at once
export const forgetThrottle = () => written.clear();
