// The quotas of tool calls and of events of a plan, without the gateway: what is wrong with them, the
// plugin a plan projects, what the portal says.

import { describe, expect, test } from 'bun:test';
import { EVENTS_QUOTA_PLUGIN, TOOLS_QUOTA_PLUGIN, typedQuotaPlugin, typedQuotaProblems, typedQuotaSummary } from '../server/domain/typed-quotas.js';
import { defaultDraft, defaultPlan } from '../server/domain/model.js';
import { buildOtoroshiApi } from '../server/otoroshi/projection.js';

const plan = (overrides) => defaultPlan({ id: 'plan_1', name: 'Counted', status: 'published', ...overrides });

describe('the quotas of tool calls and of events', () => {
  test('a whole number more than zero, of the type of the api', () => {
    expect(typedQuotaProblems(plan({ toolsQuota: { perDay: 10 } }), 'mcp')).toEqual([]);
    expect(typedQuotaProblems(plan({ toolsQuota: { perDay: 10 } }), 'ai')[0]).toContain('only the plans of an MCP server');
    expect(typedQuotaProblems(plan({ eventsQuota: { consumed: { perMonth: 5 } } }), 'http')[0]).toContain('only the plans of an event broker proxy');
    expect(typedQuotaProblems(plan({ toolsQuota: { perMinute: 0 } }), 'mcp')[0]).toContain('a whole number');
  });

  test('the plugin of a plan: each subscription counting apart, 0 no limit; none without a quota', () => {
    expect(typedQuotaPlugin(plan({ toolsQuota: { perDay: 10 } }), 'mcp')).toMatchObject({ plugin: TOOLS_QUOTA_PLUGIN, config: { partition_by: '${apikey.metadata.apim_subscription_id}', per_minute: 0, per_day: 10, per_month: 0 } });
    expect(typedQuotaPlugin(plan({ eventsQuota: { published: { perMinute: 5 } } }), 'events').config).toEqual({ partition_by: '${apikey.metadata.apim_subscription_id}', published: { per_minute: 5, per_day: 0, per_month: 0 }, consumed: { per_minute: 0, per_day: 0, per_month: 0 } });
    expect(typedQuotaPlugin(plan({}), 'mcp')).toBe(null);
    expect(typedQuotaPlugin(plan({ toolsQuota: { perDay: 10 } }), 'events')).toBe(null);
    expect(typedQuotaSummary(plan({ eventsQuota: { consumed: { perDay: 3 } } }), 'events')).toEqual({ published: null, consumed: { per_minute: null, per_day: 3, per_month: null } });
  });

  test('projected among the plugins of the plan, after its own', () => {
    const d = defaultDraft({ type: 'mcp', domain: 'x.oto.tools' });
    d.backends[0].mcp.server = 'srv';
    d.plans = [plan({ toolsQuota: { perMonth: 100 } })];
    const entity = buildOtoroshiApi({ api: { id: 'api_1', name: 'X', version: '1', workspace_id: 'ws', tags: [] }, draft: d });
    expect(entity.plans[0].plugins.plugins.map((p) => p.plugin)).toEqual([TOOLS_QUOTA_PLUGIN]);
    expect(EVENTS_QUOTA_PLUGIN).toContain('EventBrokersQuota');
  });
});
