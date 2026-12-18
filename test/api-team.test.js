// The team of an API, against a real server: changed at once by a producer to one of their teams — never to a
// team they are not in, nor to none (an administrator's) —, every version with it; handed over to another team
// otherwise, its owners accepting or declining, the API staying meanwhile; a new version taking the team of the
// others; the application of its test key following it.
//
// Needs the database of the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'api-team-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `api-team-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@api-team.test`;
let server;
const ids = {};
const tokens = { admin: 'api-team-test-token' };

async function as(who, method, path, body) {
  const res = await fetch(`${ROOT}/api/workspaces/${WS}${path}`, { method, headers: { authorization: `Bearer ${tokens[who]}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(who, method, path, body) {
  const r = await as(who, method, path, body);
  if (r.status >= 300) throw new Error(`${who} ${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function tokenOf(who) {
  const login = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email(who), password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const res = await fetch(`${ROOT}/backoffice/api/me/tokens`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'api team test' }) });
  return (await res.json()).token;
}
const teamsOf = async () => (await db`select version, team_id from apis where workspace_id = ${ids.ws} and slug = 'atlas' order by created_at`).map((a) => [a.version, a.team_id]);
const told = (kind, where = {}) => db`select * from notifications where workspace_id = ${ids.ws} and kind = ${kind} and (${where.team || null}::text is null or team_id = ${where.team || null}) and (${where.user || null}::text is null or user_id = ${where.user || null}) order by created_at`;

beforeAll(async () => {
  server = await start();
  const created = await fetch(`${ROOT}/api/workspaces`, { method: 'POST', headers: { authorization: `Bearer ${tokens.admin}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: `Api team ${RUN}`, slug: WS }) });
  ids.ws = (await created.json()).id;
  for (const [who, role] of [['ada', 'admin'], ['bob', 'producer'], ['carl', 'producer'], ['dan', 'producer']]) {
    await ok('admin', 'POST', '/members', { email: email(who), name: who, password: PASSWORD, role });
    ids[who] = (await db`select id from users where email = ${email(who)}`)[0].id;
    tokens[who] = await tokenOf(who);
  }
  // bob owns Makers and is in Third; carl owns Others, dan is a member of it
  ids.makers = (await ok('admin', 'POST', '/teams', { name: 'Makers', owner_id: ids.bob })).id;
  ids.others = (await ok('admin', 'POST', '/teams', { name: 'Others', owner_id: ids.carl })).id;
  ids.third = (await ok('admin', 'POST', '/teams', { name: 'Third', owner_id: ids.ada })).id;
  await ok('admin', 'POST', `/teams/${ids.others}/members`, { user_id: ids.dan, role: 'member' });
  await ok('admin', 'POST', `/teams/${ids.third}/members`, { user_id: ids.bob, role: 'member' });
  const v1 = await ok('bob', 'POST', '/apis', { name: 'Atlas', slug: 'atlas', version: '1.0.0', team_id: ids.makers, domain: `atlas-${RUN}.oto.tools`, contextPath: '/' });
  ids.v1 = v1.id;
  ids.v2 = (await ok('bob', 'POST', `/apis/${v1.id}/versions`, { version: '2.0.0' })).id;
  // the application of the test key of v1, as Portal › Testers makes it: in the team of the API
  ids.keyApp = (await ok('bob', 'POST', '/applications', { name: 'Atlas 1.0.0 — test key', team_id: ids.makers })).id;
  await db`update apis set testers = ${{ key_application: ids.keyApp }} where id = ${ids.v1}`;
});

afterAll(async () => {
  try {
    for (const id of [ids.v2, ids.v1]) if (id) await as('admin', 'DELETE', `/apis/${id}`);
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await fetch(`${ROOT}/api/workspaces/${WS}`, { method: 'DELETE', headers: { authorization: `Bearer ${tokens.admin}` } });
    for (const u of await db`select id from users where email like ${`%-${RUN}@api-team.test`}`) {
      for (const t of ['api_tokens', 'sessions', 'team_members', 'workspace_members', 'notification_states']) await db.unsafe(`delete from ${t} where user_id = $1`, [u.id]);
      await db`delete from users where id = ${u.id}`;
    }
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the team of an API', () => {
  test('a new version takes the team of the others; another team for it is refused', async () => {
    expect(await teamsOf()).toEqual([
      ['1.0.0', ids.makers],
      ['2.0.0', ids.makers],
    ]);
    const r = await as('admin', 'POST', '/apis', { name: 'Atlas', slug: 'atlas', version: '3.0.0', team_id: ids.others, domain: `atlas3-${RUN}.oto.tools` });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('the versions of an API keep one team');
  });

  test('changed by a producer to one of their teams only, every version with it; to none by an administrator only', async () => {
    const view = await ok('bob', 'GET', `/apis/${ids.v1}`);
    expect(view.team_name).toBe('Makers');
    expect(view.team_choices.change.map((t) => t.name)).toEqual(['Third']);
    expect(view.team_choices.none).toBe(false);
    expect(view.team_choices.hand_over.map((t) => t.name)).toEqual(['Others', 'Third']);
    expect(view.transfer).toBeNull();

    const notMine = await as('bob', 'PUT', `/apis/${ids.v1}`, { team_id: ids.others });
    expect(notMine.status).toBe(403);
    expect(notMine.body.error).toContain('hand the API over');
    expect((await as('bob', 'PUT', `/apis/${ids.v1}`, { team_id: null })).status).toBe(403);
    expect(await teamsOf()).toEqual([
      ['1.0.0', ids.makers],
      ['2.0.0', ids.makers],
    ]);

    await ok('bob', 'PUT', `/apis/${ids.v2}`, { team_id: ids.third });
    expect(await teamsOf()).toEqual([
      ['1.0.0', ids.third],
      ['2.0.0', ids.third],
    ]);
    // the application of its test key with it
    expect((await db`select team_id from applications where id = ${ids.keyApp}`)[0].team_id).toBe(ids.third);
    expect((await told('api.move', { team: ids.makers })).map((n) => [n.title, n.body])).toEqual([['Atlas moved to Third', 'By bob: its 2 versions, its requests to review and the conversations about it go with it.']]);
    expect((await told('api.move', { team: ids.third })).map((n) => n.title)).toEqual(['Atlas moved here from Makers']);
    const trail = await ok('admin', 'GET', `/audit?action=api.move`);
    expect((trail.items || trail).map((e) => e.summary).sort()).toEqual(['api Atlas 1.0.0 moved from Makers to Third', 'api Atlas 2.0.0 moved from Makers to Third']);
  });

  test('handed over to a team one is not in: its owners decline, or accept — the API stays meanwhile', async () => {
    const asked = await ok('bob', 'POST', `/apis/${ids.v1}/transfer`, { team_id: ids.others, message: 'Yours from now on' });
    expect(asked).toMatchObject({ from: { id: ids.third, name: 'Third' }, to: { id: ids.others, name: 'Others' }, message: 'Yours from now on', can_decide: false, can_cancel: true });
    expect((await as('bob', 'POST', `/apis/${ids.v1}/transfer`, { team_id: ids.others })).status).toBe(409);
    expect(await teamsOf()).toEqual([
      ['1.0.0', ids.third],
      ['2.0.0', ids.third],
    ]);
    expect((await told('api.transfer.request', { team: ids.others })).map((n) => [n.title, n.body, n.link])).toEqual([['Atlas handed over to Others by Third', 'bob asks: Yours from now on', `/apis/${ids.v1}`]]);
    // seen from every version; its owner decides, not a member of it, nor the producers who asked
    expect((await ok('carl', 'GET', `/apis/${ids.v2}`)).transfer).toMatchObject({ can_decide: true, can_cancel: false });
    expect((await as('dan', 'POST', `/apis/${ids.v1}/transfer/accept`)).status).toBe(403);
    expect((await as('bob', 'POST', `/apis/${ids.v1}/transfer/accept`)).status).toBe(403);

    await ok('carl', 'POST', `/apis/${ids.v1}/transfer/decline`, { message: 'Not ours' });
    expect(await teamsOf()).toEqual([
      ['1.0.0', ids.third],
      ['2.0.0', ids.third],
    ]);
    expect((await told('api.transfer.decline', { team: ids.third })).map((n) => [n.title, n.body])).toEqual([['Others declined Atlas', 'carl: Not ours']]);
    expect((await ok('bob', 'GET', `/apis/${ids.v1}`)).transfer).toBeNull();

    await ok('bob', 'POST', `/apis/${ids.v1}/transfer`, { team_id: ids.others });
    await ok('carl', 'POST', `/apis/${ids.v1}/transfer/accept`);
    expect(await teamsOf()).toEqual([
      ['1.0.0', ids.others],
      ['2.0.0', ids.others],
    ]);
    expect((await told('api.move', { team: ids.others })).map((n) => [n.title, n.body])).toEqual([
      ['Atlas moved here from Third', 'Handed over, accepted by carl: its 2 versions, its requests to review and the conversations about it go with it.'],
    ]);
    expect((await db`select team_id from applications where id = ${ids.keyApp}`)[0].team_id).toBe(ids.others);
    // bob no longer manages it; carl does, and gives it later to one of his teams as he likes
    expect((await ok('bob', 'GET', `/apis/${ids.v1}`)).can_manage).toBe(false);
    expect((await ok('carl', 'GET', `/apis/${ids.v1}`)).team_choices.change).toEqual([]);
    const statuses = await db`select status from api_transfers where workspace_id = ${ids.ws} order by created_at`;
    expect(statuses.map((s) => s.status)).toEqual(['declined', 'accepted']);
  });

  test('cancelled by its producers; void when the API changes team meanwhile', async () => {
    await ok('carl', 'POST', `/apis/${ids.v1}/transfer`, { team_id: ids.makers });
    await ok('carl', 'DELETE', `/apis/${ids.v1}/transfer`);
    expect((await ok('carl', 'GET', `/apis/${ids.v1}`)).transfer).toBeNull();

    await ok('carl', 'POST', `/apis/${ids.v1}/transfer`, { team_id: ids.makers });
    // an administrator gives it to another team at once: the hand-over waiting is void
    await ok('ada', 'PUT', `/apis/${ids.v1}`, { team_id: ids.third });
    expect((await ok('ada', 'GET', `/apis/${ids.v1}`)).transfer).toBeNull();
    expect((await as('bob', 'POST', `/apis/${ids.v1}/transfer/accept`)).status).toBe(404);

    // to none: the administrators answer, and are told
    await ok('ada', 'PUT', `/apis/${ids.v1}`, { team_id: null });
    expect(await teamsOf()).toEqual([
      ['1.0.0', null],
      ['2.0.0', null],
    ]);
    expect((await told('api.move', { user: ids.ada })).map((n) => n.title)).toContain('Atlas has no team any more');
  });
});
