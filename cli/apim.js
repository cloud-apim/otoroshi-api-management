#!/usr/bin/env bun
// apim — the command line of otoroshi-api-management, in the manner of otoroshictl/kubectl.
// It only talks to the admin api: every action of the console replays from here.
//
//   APIM_URL=http://localhost:9000 APIM_TOKEN=... bun cli/apim.js <command>
//
// The compiled binary is the command line too: otoroshi-apim <command> (server/bin.js).

import YAML from 'yaml';
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { inlinePageFiles, inlinePortalFiles } from '../server/domain/page-files.js';
import { SETUP_HELP, failed, formatSetup, setupRequest } from './setup.js';

const HELP = `otoroshi-apim — the command line of otoroshi-api-management

Usage: otoroshi-apim <command> [args] [--flags]    the executable: the command line, and
       otoroshi-apim [serve]                      the server, with the roles of APIM_ROLES
       otoroshi-apim setup [flags]                the setup of the gateway, in process (no server needed)
       mise run cli <command> [args] [--flags]    from a clone of the repository (bun cli/apim.js)

Global flags / env:
  --url <url>        APIM_URL      (default http://localhost:9000)
  --token <token>    APIM_TOKEN    (an api token from the console, or the bootstrap admin token)
  -o, --output       json | yaml | table (default table)

Commands:
  whoami
  users list [--console|--portal] [--q text]
                                       the accounts of the installation (an installation administrator's) and
                                       where they reach: the console of a workspace, its portal — or both
  users delete <email|id>              a person deleted: their personal applications closed and deleted, their access gone
  users sessions <email|id>            where a person is signed in: the console, the portals, from where, since when
  users sign-out <email|id> [--session handle]   one of their sessions ended, or all of them
  email test [<address>]               an email through the transport of the installation (default: to you)
  email deliveries [--q text] [--status sent|failed|kept]   the emails sent, failed, or kept without a transport
  email show <id>                                     what an email says, its links with it, while it is kept
  webhooks list <ws>                   the webhooks of a workspace: their events, their state
  webhooks add <ws> --url u [--name n] [--types a,b]   a webhook (default: every write); its secret printed once
  webhooks test|delete|secret|rotate <ws> <id>
  webhooks deliveries <ws> <id> [--status pending|succeeded|failed] [--q text]
  webhooks redeliver <ws> <id> <delivery>   one delivery again, its same id
  webhooks recover <ws> <id> --since <date> the failed since a date, replayed
  messages list <ws> [--status open|closed] [--q text]   the conversations of the portal one answers
  messages show <ws> <id>              a conversation and its messages
  messages reply <ws> <id> (--text t | -f text.md)
  messages close|reopen <ws> <id>
  gateway status
  metrics                              the metrics of the instance that answers, as Prometheus reads them
  gateway setup                        what the product needs on the gateway, created or repaired:
${SETUP_HELP}
  workspaces list
  gateway-entities list (<ws> | --installation)
                                       the entities of the gateway the flows may reference: a workspace's and
                                       every workspace's (--installation, these alone)
  gateway-entities kinds (<ws> | --installation)
                                       the kinds of entity the plugins of the gateway reference
  gateway-entities candidates (<ws> | --installation) <type>
                                       the entities of a kind on the gateway (type: group/plural, e.g.
                                       security.otoroshi.io/auth-modules), each usable or not
  gateway-entities add|remove (<ws> | --installation) <type> <id>
  workspaces shared-resources <ws> [--allow | --forbid]   whether shared resources are created in it
  workspaces location <ws> [--tenant t [--teams a,b] | --default]
                                       where its entities land on the gateway: a tenant and its teams
                                       (installation administrators); what is deployed moves there
  workspaces timezone <ws> [<zone> | --none]   the time zone of its reports (Europe/Paris…): printed, set, or none (UTC)
  workspaces domains <ws> [<domain>… | --none]
                                       the domains its APIs may be served on (api.example.com, *.example.com):
                                       printed, set, or none (any domain)
  members list <ws> [--console|--portal] [--q text]
                                       the people of a workspace, their roles and their metadata: the members
                                       of its console (admin, producer, viewer), the users of its portal
  members requests <ws> [--status pending|accepted|rejected|all] [--q text]
                                       the people who ask to join the portal (default: the ones waiting)
  members show <ws> <request|email>    a request: the answers, the motivation, the earlier requests
  members accept <ws> <request|email> [--message m]
  members reject <ws> <request|email> [--message m] [--never]
                                       declined: they may ask again after the delay of the portal, or --never;
                                       a request in steps: accept and reject decide the step it waits at
  members retry-step <ws> <request|email>   the step a request waits at — a failed call, links nobody answered — run again
  teams list <ws> [--console|--portal] [--q text]
  teams show <ws> <team>               its members and their roles; a team of the portal, who sees its secrets and its invitations
  teams invite <ws> <team> <email> [--role owner|member]
                                       a team of the portal: the person accepts or declines on the portal; an address
                                       without an account gets a link to sign up
  teams cancel <ws> <team> <invitation>
  teams role <ws> <team> <user|email> owner|member
  teams remove <ws> <team> <user|email> [--rotate]
                                       a team of the portal keeps an owner, is closed when left by everyone; --rotate makes
                                       the secrets the member could see anew (every call with the old ones stops)
  teams secrets <ws> <team> members|owners
                                       who sees the secrets of the applications of a team of the portal
  access requests <ws> [--status pending|accepted|rejected|all] [--api id] [--q text]
                                       the requests of the teams of the portal: the access to an API or a plan listed on
                                       request (semi_public), a plan out of self-service for one of their applications
  access accept <ws> <request> [--message text] [--payment offered|consumer] [--validate]
                                       the team obtains the access, or its application a subscription to the plan, granted
                                       (--validate: through the validation of the plan)
  access reject <ws> <request> [--message text]
  access list <ws> <api>               the teams that have the access to an API listed on request, and to its plans
  access grant <ws> <api> <team> [--plan id]
  access revoke <ws> <api> <team> [--plan id]
                                       its applications no longer subscribe; their subscriptions stay
  apis list <ws> [--type http|ai|mcp|events]
  apis get <ws> <api> [--kubernetes [--namespace ns]]
                                       the declarative document of an api-version (-o yaml), for apply and the
                                       remote catalogs; --kubernetes, the same as a resource Api of the controller
  apis changes <ws> <api>              what the draft changes since the last snapshot
  apis publish <ws> <api> [--comment c] [--deploy]
  apis deploy <ws> <api> [--snapshot n] [--dry-run]
  apis undeploy <ws> <api>
  apis placement <ws> <api> [--categories a,b] [--featured true|false]   where it stands in the catalogue
  apis team <ws> <api> <team> | --none  the team of the console that owns it, every version (by id or name): a
                                       producer to one of their teams, an administrator to any, or to none;
                                       its requests, its conversations and its test key follow
  apis transfer <ws> <api> [<team> [--message m] | --accept | --decline [--message m] | --cancel]
                                       hand it over to a team one is not in: its owners (or an administrator)
                                       accept or decline; without argument, the hand-over waiting
  apis testers <ws> <api> [--test-plan plan [--test-metadata k=v,…] | --test-client-id id [--test-client-secret s] | --no-test-key]
                         [--test-audience everyone|signed_in]
                         [--chat-url u [--chat-model m] [--chat-key k] | --no-chat]
                                       how the portal tries it: its test key, sent by the testers for whoever tries
                                       without a subscription — made on a plan (--test-plan, its id or name: the
                                       application of the API kept for it subscribed), or given by hand; the LLM of the chat of an MCP server (secrets sealed,
                                       APIM_TEST_CLIENT_SECRET and APIM_CHAT_KEY read when not given)
  apis reviews <ws> <api>              the reviews of its consumers, the hidden ones too
  announcements list <ws> <api>        the announcements of an api, across its versions
  announcements publish <ws> <api> --title t [-f text.md] [--quiet]
                                       published at once, its subscribers told (not with --quiet)
  announcements show <ws> <api> <id>   one of them, its text in Markdown
  announcements delete <ws> <api> <id>
  apis snapshots <ws> <api>
  apis from-openapi <ws> <api> --spec <url> | -f <file> [--domain d] [--context-path p] [--backend url] [--whole] [--add] [--dry-run]
                                                   the draft designed from an OpenAPI specification
  apis mcp-descriptor <ws> <api> --from-server [--subscription id] | -f <file> | --clear [--dry-run]
                                       the MCP descriptor of an MCP api (what its server lists, for the reference
                                       of the portal): listed by its deployed server, from a file (the result of
                                       tools/list), or removed
  apis routes <ws> <api>               the routes of the gateway the api may adopt (made usable in the workspace,
                                       gateway-entities add <ws> proxy.otoroshi.io/routes <id>), and the ones it adopts
  apis adopt <ws> <api> <route>… [--release] [--own-urls | --mount]
                                       routes adopted by the draft (--release: no longer); --own-urls: they answer on their
                                       own domains and paths, --mount: under the base url of the api (the default)
  apis export-snapshot <ws> <api> [--snapshot n]   a snapshot as a promotion document (default: the deployed one)
  promote <ws> -f <file> [--dry-run] [--deploy] [--replace-draft]
                                       take a promoted snapshot on this installation
  promote <ws> <api> --to <url> --to-token <token> [--to-workspace ws] [--snapshot n] [--dry-run] [--deploy] [--replace-draft]
                                       send a snapshot of this installation to the next one
  apply <ws> -f <file.yaml|json> [-f <file>…] [--publish] [--deploy] [--managed-by <source>]
                                       declarative documents of any kind — Workspace (made when it does not exist:
                                       installation administrators), Dictionary, SharedResource, PolicyGroup, Api,
                                       Announcement, Portal —, applied in that order
  documents <ws> [--kind Workspace|Dictionary|SharedResource|PolicyGroup|Api|Announcement]
                                       every declarative document of a workspace, as apply takes them back (YAML)
  portal pull <ws> [dir]               the design of the portal (its draft) into a folder: portal.yaml, its
                                       pages, templates, styles, script and assets beside (default ./portal)
  portal push <ws> [dir] [--publish] [--comment c] [--watch] [--force]
                                       the folder into the draft of the design (and a version with --publish);
                                       --watch pushes again on every change, and prints the preview link;
                                       --force takes over a design a catalog owns
  portal preview <ws>                  a link to the portal showing the draft, for an hour
  portal maintenance <ws> on|off [--message m] [--message-fr m]
                                       a message shown to the visitors of the portal; its administrators alone sign in
  portal publish <ws> [--comment c]    a version of the design, from the draft
  portal versions <ws>
  policy-groups list <ws>              the groups, their latest version, the apis that pin them and the ones behind
  policy-groups upgrade <ws> <group> [--publish] [--deploy]
                                       move the apis behind to its latest version: their drafts, and on demand
                                       their snapshots and their deployments (where they run)
  shared-resources list <ws>            authorization servers and shared entities, their latest version, what uses them
  shared-resources upgrade <ws> <resource> [--publish] [--deploy]
  shared-resources kinds <ws>           the kinds of entity of the gateway the workspace may create, and the excluded ones
  shared-resources exclude|include <ws> <type>…   a kind its administrators exclude, or no longer
  shared-resources template <ws> <type> the entity a new one of a kind starts from
  shared-resources create <ws> --name n --type <type> [-f entity.yaml|json] [--description d]
                                       a shared entity of any kind the workspace may create (security.otoroshi.io/auth-modules…),
                                       the template of the gateway when no file; without --type, an authorization server
  shared-resources get <ws> <resource>  its draft, as YAML (-o json for json)
  shared-resources put <ws> <resource> -f entity.yaml|json   its draft replaced
  shared-resources publish <ws> <resource> [--comment c]     a version — a shared entity is written to the gateway at once
  shared-resources project <ws> <resource>   a shared entity written to the gateway again
  shared-resources delete <ws> <resource>    once nothing uses it — a shared entity leaves the gateway with it
  dictionaries list <ws>
  dictionaries get <ws> <name>         its values, and the expression that reads them
  dictionaries set <ws> <name> -f values.json [--description d]   a static dictionary, created or replaced
  dictionaries refresh <ws> <name>     read again from its source
  dictionaries delete <ws> <name>
  subscriptions list <ws> [--status s] [--api id]
  subscriptions grant <ws> --api id --plan id --application id [--review] [--consumer-pays] [--note n] [--meta k=v,…]
                                       a subscription granted by a producer or an administrator: active at once
                                       (--review: validated as a request), a paid plan offered (--consumer-pays:
                                       paid from the portal), the terms not asked; the team of the application told
  subscriptions overrides <ws> <id> [--models a,b|all|plan] [--tools a,b|all|plan] [--scopes a,b|plan]
                            [--channels orders:publish,…|all|plan] [--rate 50/1s|plan] [--daily n] [--monthly n]
                            [--budget-usd n] [--budget-tokens n] [--budget-period day|week|month…] [-f overrides.json]
                            [--clear] [--dry-run]
                                       what a subscription has of its own instead of its plan — the models, tools,
                                       scopes, channels its keys may use, its rate limit, quotas, AI budget (its
                                       quotas of tool calls and events with -f); without an option, what applies
  subscriptions own-metadata <ws> <id> [--set name=value,…] [--unset name,…] [--clear] [-f metadata.json] [--dry-run]
                                       the metadata a subscription is given by hand, outside its fields, which its
                                       keys carry; without an option, them and what its keys carry
  subscriptions budget <ws> <id> [--reset] [--top-up] [--cancel-top-ups]
                                       its AI budget in the current period: what it spent of what it may spend,
                                       when the period ends, its top-ups, its calls by model; --reset: what it
                                       spent back to zero; --top-up: one more top-up, as its budget offers;
                                       --cancel-top-ups: its top-ups of the period taken back
  subscriptions accept|reject|suspend|resume|close <ws> <id> [--message m]
  subscriptions resync <ws> <id>       project the subscription on the gateway again
  subscriptions ending <ws> <id> <date|none>   the end date of a subscription (past: it expires; none: renewed)
  subscriptions name <ws> <id> <name|none>     the name its consumer gives it — Production key, CI —, beside its plan
  subscriptions steps <ws> <id>        where a request validated in steps stands: each step, what it said, by whom
  subscriptions retry-step <ws> <id>   the step it waits at run again: a third-party system called, the links sent anew
                                       (accept|reject decide it in its place)
  decision-endpoints list|add|edit|secret|rotate|remove <ws> [<id>] [--name n] [--url u]
                                       the third-party systems a plan validated in steps asks over HTTP
  subscriptions renew <ws> <id>        another term for a subscription with one, the same keys (from its end, or from now once ended)
  subscriptions renewal <ws> <id> accept|decline [--message m]   the review of a renewal a consumer asked for
  subscriptions usage <ws> <id>        the usage billed: the batches of calls sent to the meter of the payment provider
  subscriptions transfer <ws> <id> --plan <plan> [--api <api>]
  applications list <ws> [--user email|id]   the applications of the workspace, or of the teams of a member
  applications create <ws> --name n [--team t] [--for-user email|id]
                                       an application; for someone else (producers and administrators): in one
                                       of their teams of the console, or in their own team on the portal
  applications move <ws> <app> <team>  to another team of its side, with its subscriptions and their keys; refused
                                       while a paid subscription is under way, or when the team has an application
                                       of that name
  drift <ws>                            run drift detection and print the reports
  reports usage <ws> [--period last-month | --from 2026-10-01 --to 2026-10-31]
          [--by api|plan|application|team|subscription] [--split month|week|day] [--compare]
          [--api id] [--plan id] [--application id] [--team id] [--subscription id] [--timezone Europe/Paris]
          [-o table|json|yaml|xlsx|csv] [--out file]
                                       the calls of a period, as the usage billing counts them, with the
                                       prices of the plans; xlsx and csv written to --out (or the name
                                       the server gives) — the periods in the time zone of the workspace
                                       (UTC when it has none), or the one given
  reports schedules list <ws>         the reports sent by email each month (administrators)
  reports schedules create <ws> --name n --to a@x.com,b@y.com [--by …] [--split …] [--compare] [--format xlsx|csv]
          [--lang en|fr] [--api id] [--plan id] [--application id] [--team id] [--subscription id]
                                       the month before, in the time zone of the workspace, each month: a summary,
                                       the report attached; its first send when the next month starts
  reports schedules send|pause|resume|delete <ws> <id>
                                       sent at once (the month before now), paused, resumed, deleted
  analytics typed <ws> <api> [--from date] [--to date] [--subscription id]
                                       what an api of an extension did by its own figures: the tokens and
                                       cost of an AI api by model, the tool calls of an MCP server by tool,
                                       the events of an event broker proxy by channel
  audit <ws> [--limit n] [--q text] [--action prefix] [--from date] [--to date] [-o …|csv|xlsx|json-all] [--out file]
                                       the audit trail, the most recent first; a period from and to, included
                                       (a date alone as --to is that whole day, UTC); -o csv, xlsx or json-all
                                       downloads every event it matches (up to 50 000) to --out (or the name the
                                       server gives) — an export is itself in the audit trail
  export <ws> [--passphrase p]         the whole workspace, re-importable — its secrets sealed with the passphrase
                                       (better: APIM_EXPORT_PASSPHRASE), or left out
  import <ws> -f <file> [--passphrase p]   idempotent; deploys nothing, writes nothing to the gateway, catalogs disabled
`;

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('-')) flags[k] = argv[++i];
      else flags[k] = true;
    } else if (a === '-o' || a === '-f') {
      flags[a === '-o' ? 'output' : 'file'] = argv[++i];
      // -f again: several files (apply)
      if (a === '-f') (flags.files ||= []).push(flags.file);
    } else args.push(a);
  }
  return { args, flags };
}

const { args, flags } = parseArgs(process.argv.slice(2));
const URL_BASE = (flags.url || process.env.APIM_URL || 'http://localhost:9000').replace(/\/$/, '');
const TOKEN = flags.token || process.env.APIM_TOKEN;
const OUTPUT = flags.output || 'table';

const call = (method, path, body) => callAt(URL_BASE, TOKEN, method, path, body);

async function callAt(base, token, method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (e) {
    data = text;
  }
  if (!res.ok) {
    const details = data?.details?.errors ? `\n  - ${data.details.errors.map((e) => e.message).join('\n  - ')}` : data?.details ? ` (${JSON.stringify(data.details)})` : '';
    throw new Error(`${res.status} ${data?.error || text}${details}`);
  }
  return data;
}

function print(data, columns) {
  if (OUTPUT === 'json') return console.log(JSON.stringify(data, null, 2));
  if (OUTPUT === 'yaml') return console.log(YAML.stringify(data));
  if (!columns || !Array.isArray(data)) return console.log(YAML.stringify(data));
  const rows = data.map((d) => columns.map(([, f]) => String(typeof f === 'function' ? f(d) : d[f] ?? '')));
  const widths = columns.map(([h], i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
  console.log(line(columns.map(([h]) => h.toUpperCase())));
  rows.forEach((r) => console.log(line(r)));
}

function readDocs(file) {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.json')) {
    const d = JSON.parse(text);
    return Array.isArray(d) ? d : [d];
  }
  return YAML.parseAllDocuments(text).map((d) => d.toJSON()).filter(Boolean);
}

// the design of a portal written into a folder: its texts as files, its assets as files, portal.yaml
// naming them — the same folder a remote catalog reads
async function pullPortal(w, dir) {
  const doc = await call('GET', `/workspaces/${need(w, '<ws>')}/portal/document`);
  const spec = doc.spec;
  const files = [];
  const put = (rel, content) => {
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    files.push(rel);
    return { file: rel };
  };
  const texts = (o, name) => Object.fromEntries(Object.entries(o || {}).filter(([, t]) => t).map(([lang, t]) => [lang, put(`${name}.${lang}.md`, t)]));
  const out = { apiVersion: doc.apiVersion, kind: doc.kind, metadata: { name: doc.metadata.name }, spec: { ...spec } };
  out.spec.home = { ...spec.home, markdown: texts(spec.home?.markdown, 'home'), blocks: (spec.home?.blocks || []).map((b, i) => (b.content ? { ...b, content: texts(b.content, `home/block-${i + 1}`) } : b)) };
  out.spec.pages = (spec.pages || []).map((p) => ({ ...p, content: texts(p.content, `pages/${p.slug}`) }));
  out.spec.templates = Object.fromEntries(Object.entries(spec.templates || {}).map(([k, v]) => [k, texts(v, `templates/${k}`)]));
  // the emails: the text of each kind in each language a file (its subject beside it), the footer of their layout too
  if (spec.emails) {
    out.spec.emails = {
      layout: { ...spec.emails.layout, footer: texts(spec.emails.layout?.footer, 'emails/footer') },
      kinds: Object.fromEntries(
        Object.entries(spec.emails.kinds || {}).map(([kind, byLang]) => [kind, Object.fromEntries(Object.entries(byLang || {}).map(([lang, t]) => [lang, { subject: t.subject, body: put(`emails/${kind}.${lang}.md`, t.body) }]))])
      ),
    };
  }
  out.spec.css = spec.css ? put('styles.css', spec.css) : '';
  out.spec.script = spec.script ? put('script.js', spec.script) : '';
  out.spec.assets = [];
  for (const a of spec.assets || []) {
    const got = await call('GET', `/workspaces/${w}/portal/assets/${a.hash}`);
    put(a.path, Buffer.from(got.data, 'base64'));
    out.spec.assets.push({ path: a.path, file: a.path });
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'portal.yaml'), `# the design of the portal of ${w}: apim portal push ${w} ${dir} writes it back\n${YAML.stringify(out)}`);
  return `portal ${w}: portal.yaml and ${files.length} file(s) in ${dir}`;
}

// a folder pushed into the draft of the design: its files inlined, the assets the portal already holds
// named by their digest only
async function pushPortal(w, dir, { publish = false, comment = '', force = false } = {}) {
  const file = join(dir, 'portal.yaml');
  if (!existsSync(file)) throw new Error(`no portal.yaml in ${dir}: apim portal pull ${w} ${dir} writes one`);
  const doc = YAML.parse(readFileSync(file, 'utf8'));
  await inlinePortalFiles(doc, { readText: async (f) => readFileSync(join(dir, f), 'utf8'), readBytes: async (f) => readFileSync(join(dir, f)) });
  const remote = await call('GET', `/workspaces/${need(w, '<ws>')}/portal/document`).catch(() => null);
  const known = new Set((remote?.spec?.assets || []).map((a) => a.hash));
  doc.spec.assets = (doc.spec.assets || []).map((a) => {
    if (!a.data) return a;
    const hash = createHash('sha256').update(Buffer.from(a.data, 'base64')).digest('hex');
    return known.has(hash) ? { path: a.path, hash } : a;
  });
  const q = new URLSearchParams();
  if (publish) q.set('publish', 'true');
  if (comment) q.set('comment', comment);
  if (force) q.set('force', 'true');
  const res = await call('POST', `/workspaces/${w}/portal/apply?${q}`, doc);
  return `portal ${w}: draft ${res.action}${res.version ? `, version ${res.version}` : ''}`;
}

// the documents of a file — any kind —, the files they name read beside it: the pages, the image of an api, the text of
// an announcement, the files of a portal
async function readApiDocs(file) {
  const docs = readDocs(file);
  const readText = async (f) => readFileSync(join(dirname(file), f), 'utf8');
  const readBytes = async (f) => readFileSync(join(dirname(file), f));
  for (const d of docs) await (d?.kind === 'Portal' ? inlinePortalFiles(d, { readText, readBytes }) : inlinePageFiles(d, readText, readBytes));
  return docs;
}

// what apply did, a line a document
function appliedLine(r) {
  if (r.kind === 'Workspace') {
    const teams = [...(r.teams?.created || []).map((t) => `team ${t} created`), ...(r.teams?.updated || []).map((t) => `team ${t} updated`)];
    return [`workspace ${r.slug} ${r.action}${teams.length ? `: ${teams.join(', ')}` : ''}`, ...(r.warnings || []).map((w) => `  ! ${w}`)].join('\n');
  }
  if (r.kind === 'Announcement') return `announcement ${r.name} of ${r.api} ${r.action}${r.told ? `, ${r.told} team(s) told` : ''}`;
  if (r.kind === 'Portal') return `portal ${r.slug}: draft ${r.action}${r.version ? `, version ${r.version}` : ''}`;
  if (['PolicyGroup', 'SharedResource', 'Dictionary'].includes(r.kind)) {
    const what = { PolicyGroup: 'policy group', SharedResource: 'shared resource', Dictionary: 'dictionary' }[r.kind];
    return `${what} ${r.name} ${r.action}${r.versions ? `, version(s) ${r.versions.join(', ')} added` : ''}${r.published ? `, version ${r.published} published` : ''}`;
  }
  return `api ${r.api.slug} ${r.api.version} ${r.action}${r.snapshot ? `, snapshot ${r.snapshot}` : ''}${r.deployment ? `, ${r.deployment}` : ''}`;
}

// a team of the console of a workspace, by its id or its name
async function consoleTeam(w, wanted) {
  const teams = await call('GET', `/workspaces/${w}/teams?side=console`);
  const found = teams.filter((t) => t.id === wanted || t.name.toLowerCase() === String(wanted).toLowerCase());
  if (!found.length) throw new Error(`no team of the console ${wanted}`);
  if (found.length > 1) throw new Error(`${found.length} teams named ${wanted}: give its id (${found.map((t) => t.id).join(', ')})`);
  return found[0];
}

const need = (v, what) => {
  if (!v) {
    console.error(`missing ${what}\n\n${HELP}`);
    process.exit(2);
  }
  return v;
};

function printPromotion(r) {
  if (OUTPUT !== 'table') return print(r);
  const s = r.source;
  console.log(`${r.dryRun ? 'dry run: ' : ''}snapshot #${s.snapshot.number} of ${s.api.name} ${s.api.version}, from ${s.installation} (${r.digest.slice(0, 19)}…)`);
  console.log(`  into the api ${r.api.slug} ${r.api.version}${r.api.created ? ', created by this promotion' : ''}${r.running ? `, where #${r.running.number} runs` : ', where nothing runs yet'}`);
  if (r.already) console.log(`  already here as snapshot #${r.already.number}`);
  else if (!r.dryRun) console.log(`  promoted as snapshot #${r.snapshot.number}`);
  if (r.changes) {
    console.log('changes compared with what runs here:');
    r.changes.forEach((x) => console.log(`  ${x.op === 'add' ? '+' : x.op === 'remove' ? '-' : '~'} ${x.path}`));
    if (!r.changes.length) console.log('  none');
  }
  console.log('gateway changes:');
  (r.gateway?.changes || []).forEach((x) => console.log(`  ${x.op} ${x.path || 'the Api, new on this gateway'}`));
  if (!r.gateway?.changes?.length) console.log('  none: the gateway already holds exactly this');
  (r.vault_refs || []).forEach((v) => console.log(`vault reference ${v.ref}: ${v.status}`));
  if (r.draft?.pending) console.log(r.draft.replaced ? 'the draft here had changes: replaced by the snapshot' : 'the draft here has changes that are not in a snapshot: --replace-draft to replace it');
  (r.validation?.errors || []).forEach((x) => console.log(`error: ${x.message}`));
  (r.warnings || []).forEach((x) => console.log(`warning: ${x.message}`));
  if (r.deployment) console.log(`deployment: ${r.deployment.deployment?.status || r.deployment.status}`);
}

const deployLabel = (a) => (!a.last_snapshot ? 'draft only' : a.deployment?.action === 'deploy' && a.deployment?.status === 'deployed' ? 'deployed' : a.deployment?.status || 'not deployed');

async function main() {
  const [cmd, sub, a1, a2, a3] = args;
  if (!cmd || cmd === 'help' || flags.help) return console.log(HELP);
  if (!TOKEN) throw new Error('no token: set APIM_TOKEN or --token (create one in the console: user menu > API tokens)');
  const ws = (w) => `/workspaces/${need(w, '<ws>')}`;
  switch (cmd) {
    case 'whoami':
      return print((await call('GET', '/me')).user);
    case 'users': {
      if (sub === 'delete') {
        const r = await call('DELETE', `/users/${encodeURIComponent(need(a1, '<email|id>'))}`);
        if (OUTPUT !== 'table') return print(r);
        return console.log(`${r.email} deleted: ${r.applications} application(s), ${r.subscriptions} subscription(s) closed`);
      }
      if (sub === 'sessions') {
        const who = encodeURIComponent(need(a1, '<email|id>'));
        return print(await call('GET', `/users/${who}/sessions`), [['face', 'face'], ['workspace', (x) => x.workspace || ''], ['since', 'created_at'], ['last used', (x) => x.last_seen_at || ''], ['from', (x) => x.ip || ''], ['with', (x) => (x.user_agent || '').slice(0, 60)], ['handle', 'handle']]);
      }
      if (sub === 'sign-out') {
        const who = encodeURIComponent(need(a1, '<email|id>'));
        const r = await call('DELETE', `/users/${who}/sessions${typeof flags.session === 'string' ? `/${encodeURIComponent(flags.session)}` : ''}`);
        return console.log(`${r.ended} session(s) ended`);
      }
      if (sub && sub !== 'list') throw new Error(`unknown users subcommand ${sub}`);
      const q = new URLSearchParams({ limit: '200' });
      if (flags.q) q.set('q', flags.q);
      const side = flags.console ? 'console' : flags.portal ? 'portal' : null;
      if (side) q.set('access', side);
      const reach = (u, portal) => (u.memberships || []).filter((m) => (m.role === 'consumer') === portal).map((m) => (portal ? m.workspace : `${m.workspace}(${m.role})`)).join(' ');
      return print((await call('GET', `/users?${q}`)).items, [['email', 'email'], ['name', 'name'], ['admin', (u) => (u.is_admin ? (u.bootstrap ? 'bootstrap' : 'yes') : '')], ['console', (u) => reach(u, false)], ['portal', (u) => reach(u, true)], ['id', 'id']]);
    }
    case 'metrics':
      return process.stdout.write(await call('GET', '/metrics'));
    case 'reports': {
      if (sub === 'schedules') {
        // the reports sent by email each month: reports schedules list|create|send|pause|resume|delete <ws> [id]
        const [action, w, id] = [a1, a2, a3];
        const S = `${ws(need(w, '<ws>'))}/report-schedules`;
        if (!action || action === 'list') {
          const list = await call('GET', S);
          return print(list, [['name', 'name'], ['to', (x) => x.recipients.join(', ')], ['by', (x) => x.params.by], ['format', (x) => x.params.format], ['sent', (x) => x.last_sent_at || 'not yet'], ['enabled', (x) => (x.enabled ? 'yes' : 'paused')], ['id', 'id']]);
        }
        if (action === 'create') {
          const params = { by: flags.by || 'api', split: flags.split || 'none', compare: !!flags.compare, format: flags.format || 'xlsx' };
          for (const k of ['api', 'plan', 'application', 'team', 'subscription']) if (typeof flags[k] === 'string') params[k] = flags[k];
          const r = await call('POST', S, { name: need(flags.name, '--name <name>'), recipients: String(need(flags.to, '--to a@x.com,b@y.com')).split(','), params, lang: flags.lang || 'en' });
          if (OUTPUT !== 'table') return print(r);
          return console.log(`monthly email ${r.name} (${r.id}): to ${r.recipients.join(', ')}, its first send when the next month starts`);
        }
        const target = `${S}/${need(id, '<id>')}`;
        if (action === 'send') {
          const r = await call('POST', `${target}/send`);
          if (OUTPUT !== 'table') return print(r);
          return console.log(`the report of ${r.month} (${r.file}, ${r.bytes} bytes): ${r.results.map((x) => `${x.to} ${x.status}${x.error ? ` — ${x.error}` : ''}`).join(', ')}`);
        }
        if (action === 'pause' || action === 'resume') return print(await call('PUT', target, { enabled: action === 'resume' }), [['name', 'name'], ['enabled', (x) => (x.enabled ? 'yes' : 'paused')]]);
        if (action === 'delete') return console.log((await call('DELETE', target)).deleted ? 'deleted' : '');
        throw new Error('reports schedules list|create|send|pause|resume|delete <ws> [id]');
      }
      if (sub !== 'usage') throw new Error('reports usage|schedules <ws> …');
      const q = new URLSearchParams();
      for (const k of ['period', 'from', 'to', 'by', 'split', 'api', 'plan', 'application', 'team', 'subscription', 'timezone']) if (typeof flags[k] === 'string') q.set(k, flags[k]);
      if (!q.has('period') && !q.has('from')) q.set('period', 'last-month');
      if (flags.compare) q.set('compare', 'true');
      const path = `${ws(a1)}/reports/usage`;
      if (['xlsx', 'csv'].includes(OUTPUT)) {
        q.set('format', OUTPUT);
        const res = await fetch(`${URL_BASE}/api${path}?${q}`, { headers: { authorization: `Bearer ${TOKEN}` } });
        if (!res.ok) throw new Error(`${res.status} ${(await res.json().catch(() => ({}))).error || ''}`);
        const target = typeof flags.out === 'string' ? flags.out : /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || `usage.${OUTPUT}`;
        writeFileSync(target, new Uint8Array(await res.arrayBuffer()));
        return console.error(`written: ${target}`);
      }
      const r = await call('GET', `${path}?${q}`);
      if (OUTPUT !== 'table') return print(r);
      const wall = (t) => new Intl.DateTimeFormat('sv-SE', { timeZone: r.timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
      console.log(`${wall(r.period.from)} to ${wall(r.period.to)} (${r.timezone || 'UTC'}, excluded), by ${r.by}${r.previous ? `, against ${wall(r.previous.from)} to ${wall(r.previous.to)}` : ''}`);
      for (const n of r.notes || []) console.log(`  approximate: ${n}`);
      const total = { names: { [r.by === 'subscription' ? 'application' : r.by === 'plan' ? 'api' : r.by]: 'Total' }, ...r.totals, previous: { calls: r.totals.previous_calls }, change: r.totals.previous_calls ? (r.totals.calls - r.totals.previous_calls) / r.totals.previous_calls : null };
      const name = (x) => Object.values(x.names).filter(Boolean).join(' › ');
      return print([...r.rows, total], [
        [r.by, name],
        ['calls', (x) => x.calls],
        ...(r.previous ? [['change', (x) => (x.change === null || x.change === undefined ? '' : `${x.change >= 0 ? '+' : ''}${Math.round(x.change * 1000) / 10}%`)]] : []),
        ['errors', (x) => x.errors],
        ['billed', (x) => x.billed],
        ...(r.ai
          ? [
              ['tokens', (x) => (x.input_tokens || 0) + (x.output_tokens || 0)],
              ['AI cost $', (x) => Number(x.cost_usd || 0).toFixed(4)],
              ['gCO2eq', (x) => Number((x.gwp_kgco2eq || 0) * 1000).toFixed(2)],
            ]
          : []),
        ...(r.mcp ? [['tool calls', (x) => x.tool_calls || 0]] : []),
        ...(r.events ? [['published', (x) => x.events_published || 0], ['consumed', (x) => x.events_consumed || 0]] : []),
        ...r.currencies.map((c) => [c, (x) => (x.amounts?.[c] ?? 0).toFixed(2)]),
      ]);
    }
    case 'analytics': {
      if (sub !== 'typed' || !a2) throw new Error('analytics typed <ws> <api> [--from date] [--to date] [--subscription id]');
      const q = new URLSearchParams({ api: a2 });
      for (const k of ['from', 'to', 'subscription']) if (typeof flags[k] === 'string') q.set(k, flags[k]);
      const r = await call('GET', `${ws(a1)}/analytics/typed?${q}`);
      if (OUTPUT !== 'table') return print(r);
      console.log(`${r.type}, ${r.range.from.slice(0, 16)} to ${r.range.to.slice(0, 16)} (UTC): ${Object.entries(r.totals).map(([k, v]) => `${k} ${v}`).join(', ')}`);
      if (r.type === 'ai')
        return print(r.byModel, [
          ['model', 'key'],
          ['completions', 'calls'],
          ['tokens in', 'input_tokens'],
          ['tokens out', 'output_tokens'],
          ['cost (USD)', (x) => x.cost_usd.toFixed(4)],
          ['$ / 1k tokens', (x) => (x.cost_per_1k_tokens_usd === null ? '' : x.cost_per_1k_tokens_usd.toFixed(6))],
          ['gCO2eq', (x) => (x.gwp_kgco2eq * 1000).toFixed(3)],
          ['Wh', (x) => (x.energy_kwh * 1000).toFixed(3)],
        ]);
      if (r.type === 'mcp') return print(r.byTool, [['tool', 'key'], ['tool calls', 'tool_calls'], ['failed', 'failed'], ['avg ms', (x) => x.avg_ms ?? '']]);
      if (r.type === 'events')
        return print(r.byChannel, [
          ['channel', 'key'],
          ['published', 'published'],
          ['refused', 'publish_failed'],
          ['consumed', 'consumed'],
          ['acked', 'acked'],
          ['publish ms', (x) => x.publish_avg_ms ?? ''],
        ]);
      return;
    }
    case 'gateway': {
      if (sub !== 'setup') return print(await call('GET', '/gateway/status'));
      const report = await call('POST', '/gateway/setup', setupRequest(flags));
      if (OUTPUT === 'json' || OUTPUT === 'yaml') return print(report);
      console.log(formatSetup(report));
      if (failed(report)) process.exit(1);
      return;
    }
    case 'gateway-entities': {
      // a workspace, or the installation: what every workspace may reference
      const installation = flags.installation !== undefined && flags.installation !== false;
      const base = installation ? '/gateway/entities' : `${ws(a1)}/gateway-entities`;
      // --installation reads the word after it as its value: the type, then
      const [type, id] = !installation ? [a2, a3] : typeof flags.installation === 'string' ? [flags.installation, a1] : [a1, a2];
      if (sub === 'list' || !sub) {
        const r = await call('GET', base);
        if (OUTPUT !== 'table') return print(r.usable);
        const kinds = new Map(r.types.map((t) => [t.type, t.kind]));
        return print(r.usable, [['kind', (u) => kinds.get(u.type) || u.type], ['id', 'id'], ['name', 'name'], ['usable', (u) => (u.scope === 'installation' ? 'every workspace' : 'this workspace')]]);
      }
      if (sub === 'kinds') {
        const r = await call('GET', base);
        return print(r.types, [['kind', 'kind'], ['type', 'type'], ['plugins', (t) => t.plugins.length]]);
      }
      if (sub === 'candidates') {
        const list = await call('GET', `${base}/candidates?type=${encodeURIComponent(need(type, '<type>'))}`);
        return print(list, [['id', 'id'], ['name', 'name'], ['usable', (e) => (e.usable === 'installation' ? 'every workspace' : e.usable ? 'yes' : '')]]);
      }
      if (sub === 'add' || sub === 'remove') {
        need(type, '<type>');
        need(id, '<id>');
        const scope = installation ? 'installation' : 'workspace';
        const mine = (await call('GET', base)).usable.filter((u) => u.scope === scope).map((u) => ({ type: u.type, id: u.id }));
        const rest = mine.filter((u) => !(u.type === type && u.id === id));
        const items = sub === 'add' ? [...rest, { type, id }] : rest;
        const r = await call('PUT', base, { items });
        if (OUTPUT !== 'table') return print(r);
        return console.log(`${id}: ${sub === 'add' ? 'usable' : 'no longer usable'} ${installation ? 'in every workspace' : `in ${a1}`}`);
      }
      throw new Error('gateway-entities list|kinds|candidates|add|remove');
    }
    case 'workspaces': {
      if (sub === 'timezone') {
        const given = args[3];
        const r = given || flags.none ? await call('PUT', ws(a1), { timezone: flags.none ? null : given }) : await call('GET', ws(a1));
        if (OUTPUT !== 'table') return print({ timezone: r.timezone || null });
        return console.log(r.timezone || 'UTC (none set)');
      }
      if (sub === 'domains') {
        const given = args.slice(3);
        const r = given.length || flags.none ? await call('PUT', ws(a1), { api_domains: flags.none ? [] : given }) : await call('GET', ws(a1));
        if (OUTPUT !== 'table') return print({ api_domains: r.api_domains });
        return console.log(r.api_domains?.length ? r.api_domains.join('\n') : 'any domain');
      }
      if (sub === 'location') {
        const where = (w) => w?.gateway_location || { tenant: 'default', teams: ['default'] };
        let r;
        if (flags.default) r = await call('PUT', ws(a1), { gateway_location: null });
        else if (typeof flags.tenant === 'string')
          r = await call('PUT', ws(a1), { gateway_location: { tenant: flags.tenant, teams: typeof flags.teams === 'string' ? flags.teams.split(',').map((t) => t.trim()).filter(Boolean) : [] } });
        else r = await call('GET', ws(a1));
        if (OUTPUT !== 'table') return print(where(r));
        return console.log(`tenant ${where(r).tenant}, teams ${where(r).teams.join(', ')}`);
      }
      if (sub === 'shared-resources') {
        if (flags.allow && flags.forbid) throw new Error('--allow or --forbid, not both');
        const r = flags.allow || flags.forbid ? await call('PUT', ws(a1), { allow_shared_resources: !!flags.allow }) : await call('GET', ws(a1));
        if (OUTPUT !== 'table') return print({ allow_shared_resources: r.allow_shared_resources !== false });
        return console.log(r.allow_shared_resources !== false ? 'shared resources are created in this workspace' : 'no shared resource is created in this workspace: the ones it has keep working');
      }
      return print(await call('GET', '/workspaces'), [['slug', 'slug'], ['name', 'name'], ['api_domains', (w) => (w.api_domains || []).join(' ')], ['shared resources', (w) => (w.allow_shared_resources !== false ? 'allowed' : 'not created')], ['id', 'id']]);
    }
    case 'members': {
      const answers = (x) => Object.entries(x.answers || x.metadata || {}).map(([k, v]) => `${k}=${v}`).join(' ');
      if (sub === 'list' || !sub) {
        const q = String(flags.q || '').toLowerCase();
        const side = flags.console ? '?side=console' : flags.portal ? '?side=portal' : '';
        const list = (await call('GET', `${ws(a1)}/members${side}`)).filter((m) => !q || `${m.email} ${m.name} ${m.role} ${answers(m)}`.toLowerCase().includes(q));
        return print(list, [['email', 'email'], ['name', 'name'], ['role', 'role'], ['metadata', answers], ['id', 'id']]);
      }
      if (sub === 'requests') {
        const q = new URLSearchParams({ limit: '200' });
        const status = flags.status === undefined ? 'pending' : flags.status;
        if (status && status !== 'all') q.set('status', status);
        if (flags.q) q.set('q', flags.q);
        const r = await call('GET', `${ws(a1)}/membership-requests?${q}`);
        if (OUTPUT !== 'table') return print(r);
        return print(r.items, [['email', 'email'], ['status', (x) => (x.blocked ? 'rejected (for good)' : x.status)], ['via', 'via'], ['asked', 'created_at'], ['answers', answers], ['id', 'id']]);
      }
      const target = encodeURIComponent(need(a2, '<request|email>'));
      if (sub === 'show') return print(await call('GET', `${ws(a1)}/membership-requests/${target}`));
      if (sub === 'accept' || sub === 'reject') {
        const body = sub === 'accept' ? { message: flags.message || '' } : { message: flags.message || '', retry: flags.never ? 'never' : 'delay' };
        const r = await call('POST', `${ws(a1)}/membership-requests/${target}/${sub}`, body);
        if (OUTPUT !== 'table') return print(r);
        // still waiting: the next step of its review
        if (r.status === 'pending') return console.log(`${r.email}: step decided, waiting for step ${r.process.at + 1} of ${r.process.steps.length}`);
        return console.log(`${r.email}: ${r.status}${r.status === 'rejected' ? (r.blocked ? ', may not ask again' : `, may ask again from ${String(r.retry_at).slice(0, 10)}`) : `, ${r.member}`}`);
      }
      if (sub === 'retry-step') {
        const r = await call('POST', `${ws(a1)}/membership-requests/${target}/step/retry`);
        if (OUTPUT !== 'table') return print(r);
        return console.log(`${r.email}: step ${r.process.at + 1} of ${r.process.steps.length} run again`);
      }
      throw new Error('members list|requests|show|accept|reject|retry-step');
    }
    case 'teams': {
      const T = (t) => `${ws(a1)}/teams/${encodeURIComponent(need(t, '<team>'))}`;
      // a member by id or by email, among the members of the team
      const memberOf = async (team, who) => {
        need(who, '<user|email>');
        const t = await call('GET', T(team));
        const m = t.members.find((x) => x.id === who || x.email.toLowerCase() === String(who).toLowerCase());
        if (!m) throw new Error(`${who} is not a member of ${t.name}`);
        return m;
      };
      if (sub === 'list' || !sub) {
        const q = String(flags.q || '').toLowerCase();
        const side = flags.console ? '?side=console' : flags.portal ? '?side=portal' : '';
        const list = (await call('GET', `${ws(a1)}/teams${side}`)).filter((t) => !q || `${t.name} ${t.id}`.toLowerCase().includes(q));
        return print(list, [['name', 'name'], ['side', 'side'], ['personal', (t) => (t.personal ? 'yes' : '')], ['members', 'members_count'], ['applications', 'applications_count'], ['secrets', (t) => (t.side === 'portal' ? t.secrets : '')], ['id', 'id']]);
      }
      if (sub === 'show') {
        const t = await call('GET', T(a2));
        if (OUTPUT !== 'table') return print(t);
        console.log(`${t.name} — a team of the ${t.side}${t.personal ? ', personal' : ''}${t.side === 'portal' ? `, its secrets seen by ${t.secrets === 'owners' ? 'its owners only' : 'every member'}` : ''}`);
        print(t.members, [['email', 'email'], ['name', 'name'], ['role', 'role'], ['id', 'id']]);
        if (t.invitations?.length) {
          console.log('\ninvitations waiting');
          print(t.invitations, [['email', 'email'], ['role', 'role'], ['expires', 'expires_at'], ['id', 'id']]);
        }
        return;
      }
      if (sub === 'invite') {
        await call('POST', `${T(a2)}/invitations`, { email: need(a3, '<email>'), role: flags.role || 'member' });
        return console.log(`${a3} invited: they accept or decline on the portal`);
      }
      if (sub === 'cancel') {
        await call('DELETE', `${T(a2)}/invitations/${encodeURIComponent(need(a3, '<invitation>'))}`);
        return console.log('invitation cancelled');
      }
      if (sub === 'role') {
        const m = await memberOf(a2, a3);
        const role = need(args[5], 'owner|member');
        await call('POST', `${T(a2)}/members`, { user_id: m.id, role });
        return console.log(`${m.email} is ${role}`);
      }
      if (sub === 'remove') {
        const m = await memberOf(a2, a3);
        const r = await call('DELETE', `${T(a2)}/members/${m.id}${flags.rotate ? '?rotate=true' : ''}`);
        if (OUTPUT !== 'table') return print(r);
        return console.log(`${m.email} removed${r.closed ? ` — the team left by everyone is closed: ${r.closed.applications} application(s), ${r.closed.subscriptions} subscription(s)` : ''}${r.rotated ? ` — ${r.rotated} secret(s) made anew` : ''}${r.failed?.length ? ` — not rotated: ${r.failed.map((f) => f.client_id).join(', ')}` : ''}`);
      }
      if (sub === 'secrets') {
        const value = need(a3, 'members|owners');
        await call('PUT', T(a2), { secrets: value });
        return console.log(value === 'owners' ? 'the secrets of its applications are seen by its owners only' : 'every member sees the secrets of its applications');
      }
      throw new Error('teams list|show|invite|cancel|role|remove|secrets');
    }
    case 'access': {
      const R = (id) => `${ws(a1)}/access-requests/${encodeURIComponent(need(id, '<request>'))}`;
      const what = (r) => (r.kind === 'subscription' ? `plan ${r.plan_name || r.plan_id} for ${r.application_name}` : r.plan_id ? `plan ${r.plan_name || r.plan_id}` : 'the api');
      if (sub === 'requests' || !sub) {
        const status = flags.status === 'all' ? '' : flags.status || 'pending';
        const query = new URLSearchParams({ limit: String(flags.limit || 100), ...(status ? { status } : {}), ...(flags.api ? { api: flags.api } : {}), ...(flags.q ? { q: flags.q } : {}) });
        const page = await call('GET', `${ws(a1)}/access-requests?${query}`);
        if (OUTPUT !== 'table') return print(page);
        return print(page.items, [['team', 'team_name'], ['api', (r) => `${r.api_name} ${r.api_version}`], ['asks for', what], ['by', 'email'], ['status', 'status'], ['asked', 'created_at'], ['id', 'id']]);
      }
      if (sub === 'accept') {
        const r = await call('POST', `${R(a2)}/accept`, { message: flags.message || '', payment: flags.payment || 'offered', skip_validation: !flags.validate });
        if (OUTPUT !== 'table') return print(r);
        return console.log(r.kind === 'subscription' ? `${r.application_name} granted plan ${r.plan_name}: subscription ${r.subscription_id}` : `${r.team_name} has the access to ${what(r)} of ${r.api_name} ${r.api_version}`);
      }
      if (sub === 'reject') {
        const r = await call('POST', `${R(a2)}/reject`, { message: flags.message || '' });
        if (OUTPUT !== 'table') return print(r);
        return console.log(`the request of ${r.team_name} is rejected: they are told`);
      }
      const A = `${ws(a1)}/apis/${encodeURIComponent(need(a2, '<api>'))}/access`;
      const rows = (x) => [...x.api.map((t) => ({ ...t, plan: '' })), ...Object.entries(x.plans).flatMap(([p, l]) => l.map((t) => ({ ...t, plan: p })))];
      const show = (x) => (OUTPUT !== 'table' ? print(x) : print(rows(x), [['team', 'name'], ['plan', (t) => t.plan || '(the api)'], ['id', 'id']]));
      if (sub === 'list') return show(await call('GET', A));
      if (sub === 'grant') return show(await call('POST', A, { team_id: need(a3, '<team>'), plan_id: flags.plan || null }));
      if (sub === 'revoke') return show(await call('DELETE', `${A}/${encodeURIComponent(need(a3, '<team>'))}${flags.plan ? `?plan=${encodeURIComponent(flags.plan)}` : ''}`));
      throw new Error('access requests|accept|reject|list|grant|revoke');
    }
    case 'apis': {
      const w = a1;
      const api = a2;
      switch (sub) {
        case 'list':
          return print(await call('GET', `${ws(w)}/apis${typeof flags.type === 'string' ? `?type=${encodeURIComponent(flags.type)}` : ''}`), [
            ['name', 'name'],
            ['version', 'version'],
            ['type', 'type'],
            ['slug', 'slug'],
            ['lifecycle', 'lifecycle'],
            ['gateway', deployLabel],
            ['snapshot', (a) => (a.last_snapshot ? `#${a.last_snapshot}` : '')],
            ['plans', 'plans_count'],
            ['subs', 'active_subscriptions'],
            ['id', 'id'],
          ]);
        case 'get': {
          const q = flags.kubernetes ? `?format=kubernetes${typeof flags.namespace === 'string' ? `&namespace=${encodeURIComponent(flags.namespace)}` : ''}` : '';
          const doc = await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/document${q}`);
          if (OUTPUT === 'table') return console.log(YAML.stringify(doc));
          return print(doc);
        }
        case 'changes': {
          const c = await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/changes`);
          if (!c.changes) return console.log('no snapshot yet: everything is new');
          if (!c.changes.length) return console.log(`no change since snapshot #${c.snapshot.number}`);
          c.changes.forEach((x) => console.log(`${x.op === 'add' ? '+' : x.op === 'remove' ? '-' : '~'} ${x.path}`));
          return;
        }
        case 'publish': {
          const r = await call('POST', `${ws(w)}/apis/${need(api, '<api>')}/publish`, { comment: flags.comment || '', deploy: !!flags.deploy });
          console.log(`snapshot #${r.snapshot.number} published${r.deployment ? `, deployment ${r.deployment.deployment.status}` : ''}`);
          (r.warnings || []).forEach((x) => console.log(`warning: ${x.message}`));
          return;
        }
        case 'deploy': {
          const r = await call('POST', `${ws(w)}/apis/${need(api, '<api>')}/deploy`, { snapshot: flags.snapshot, dry_run: !!flags['dry-run'] });
          if (r.dryRun) {
            console.log(`dry run: snapshot #${r.snapshot.number}${r.running ? ` replaces #${r.running.number}` : ' (first deployment)'}`);
            console.log('catalogue changes:');
            (r.changes || []).forEach((x) => console.log(`  ${x.op} ${x.path}`));
            console.log('gateway changes:');
            (r.gatewayChanges || []).forEach((x) => console.log(`  ${x.op} ${x.path}`));
            if (!r.gatewayChanges?.length) console.log('  none: the gateway already holds exactly this');
            (r.warnings || []).forEach((x) => console.log(`warning: ${x.message}`));
            return;
          }
          console.log(`snapshot #${r.snapshot.number}: ${r.deployment.status}${r.deployment.error ? ` (${r.deployment.error})` : ''}`);
          return;
        }
        case 'undeploy':
          return print(await call('POST', `${ws(w)}/apis/${need(api, '<api>')}/undeploy`));
        case 'team': {
          need(api, '<api>');
          const team = flags.none ? null : await consoleTeam(w, need(a3, '<team> or --none'));
          const r = await call('PUT', `${ws(w)}/apis/${api}`, { team_id: team?.id || null });
          return OUTPUT !== 'table' ? print(r) : console.log(`${r.name}, every version: ${team ? `owned by ${team.name}` : 'no team, its administrators answer'}`);
        }
        case 'transfer': {
          const T = `${ws(w)}/apis/${need(api, '<api>')}/transfer`;
          const text = typeof flags.message === 'string' ? flags.message : '';
          if (flags.accept || flags.decline) {
            const r = await call('POST', `${T}/${flags.accept ? 'accept' : 'decline'}`, { message: text });
            return OUTPUT !== 'table' ? print(r) : console.log(r.accepted ? `accepted: ${r.team.name} owns it, every version` : 'declined: it stays where it is');
          }
          if (flags.cancel) {
            await call('DELETE', T);
            return console.log('the hand-over cancelled');
          }
          if (a3) {
            const team = await consoleTeam(w, a3);
            const r = await call('POST', T, { team_id: team.id, message: text });
            return OUTPUT !== 'table' ? print(r) : console.log(`handed over to ${team.name}: its owners accept or decline it`);
          }
          const { transfer } = await call('GET', `${ws(w)}/apis/${api}`);
          if (OUTPUT !== 'table') return print(transfer);
          if (!transfer) return console.log('no hand-over waits');
          return console.log(`handed over to ${transfer.to.name}${transfer.from ? ` by ${transfer.from.name}` : ''}${transfer.requested_by ? ` (${transfer.requested_by.email})` : ''}, ${String(transfer.created_at).slice(0, 10)}${transfer.message ? `: ${transfer.message}` : ''}`);
        }
        case 'placement': {
          const body = {};
          if (flags.categories !== undefined) body.categories = String(flags.categories === true ? '' : flags.categories).split(',').map((c) => c.trim()).filter(Boolean);
          if (flags.featured !== undefined) body.featured = flags.featured !== 'false';
          return print(await call('PUT', `${ws(w)}/apis/${need(api, '<api>')}/placement`, body));
        }
        case 'testers': {
          const T = `${ws(w)}/apis/${need(api, '<api>')}/testers`;
          // made on a plan: the product subscribes the application of the API kept for it
          if (flags['test-plan']) {
            const { plans } = await call('GET', `${ws(w)}/apis/${api}/plans`);
            const plan = plans.find((p) => p.id === flags['test-plan'] || p.name.toLowerCase() === String(flags['test-plan']).toLowerCase());
            if (!plan) throw new Error(`no plan ${flags['test-plan']} on the deployed version of this api`);
            const metadata = Object.fromEntries(String(flags['test-metadata'] || '').split(',').filter((x) => x.includes('=')).map((x) => x.split('=').map((y) => y.trim())));
            const t = await call('POST', `${T}/test-key`, { plan_id: plan.id, metadata, audience: flags['test-audience'] || 'everyone' });
            if (OUTPUT !== 'table') return print(t);
            return console.log(`test key: the key of ${t.test_key.application_name} on plan ${t.test_key.plan_name} (${t.test_key.subscription_id}), for ${t.test_key.audience === 'everyone' ? 'everyone' : 'the people signed in'}`);
          }
          const body = {};
          if (flags['no-chat'] || flags.chat === false) body.chat = null;
          else if (flags['chat-url']) body.chat = { url: flags['chat-url'], model: flags['chat-model'] || '', apiKey: flags['chat-key'] || process.env.APIM_CHAT_KEY || '' };
          if (flags['no-test-key']) body.test_key = null;
          else if (flags['test-client-id'])
            body.test_key = { client_id: flags['test-client-id'], client_secret: flags['test-client-secret'] || process.env.APIM_TEST_CLIENT_SECRET || '', audience: flags['test-audience'] || 'everyone' };
          const t = Object.keys(body).length ? await call('PUT', T, body) : await call('GET', T);
          if (OUTPUT !== 'table') return print(t);
          console.log(
            t.test_key
              ? `test key: ${t.test_key.subscription_id ? `the key of ${t.test_key.application_name} on plan ${t.test_key.plan_name} (${t.test_key.status})` : t.test_key.client_id}, for ${t.test_key.audience === 'everyone' ? 'everyone' : 'the people signed in'}`
              : 'test key: none'
          );
          if (t.type === 'mcp') console.log(t.chat ? `chat: ${t.chat.url}${t.chat.model ? ` (${t.chat.model})` : ''}${t.chat.apiKey ? `, key ${t.chat.apiKey}` : ''}` : 'chat: none');
          return;
        }
        case 'reviews': {
          const r = await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/reviews`);
          if (OUTPUT !== 'table') return print(r);
          console.log(r.rating ? `${r.rating.average}/5 from ${r.rating.count} review(s)` : 'no review shown');
          return print(r.reviews, [['rating', 'rating'], ['author', 'author'], ['hidden', (x) => (x.hidden ? 'hidden' : '')], ['comment', 'comment'], ['id', 'id']]);
        }
        case 'from-openapi': {
          // the draft designed from a specification: its url, or a local file
          const body = {
            ...(flags.file ? { content: readFileSync(flags.file, 'utf8') } : { url: need(flags.spec, '--spec <url> or -f <file>') }),
            ...(typeof flags.domain === 'string' ? { domain: flags.domain } : {}),
            ...(typeof flags['context-path'] === 'string' ? { contextPath: flags['context-path'] } : {}),
            ...(typeof flags.backend === 'string' ? { backend: flags.backend } : {}),
            mode: flags.whole ? 'whole' : 'paths',
            resources: flags.add ? 'add' : 'replace',
          };
          const r = await call('POST', `${ws(w)}/apis/${need(api, '<api>')}/design/openapi${flags['dry-run'] ? '?dry_run=true' : ''}`, body);
          if (OUTPUT !== 'table') return print(r);
          if (r.error) throw new Error(r.error);
          const rep = r.report;
          console.log(`${flags['dry-run'] ? 'dry run: ' : ''}${r.summary.title} ${r.summary.version} (${r.summary.format}), exposed on ${rep.entrypoint.domain}${rep.entrypoint.contextPath === '/' ? '' : rep.entrypoint.contextPath}`);
          console.log(`backend ${rep.backend.name}${rep.backend.created ? ' (new)' : ''}: ${rep.backend.target.hostname}:${rep.backend.target.port}, root ${rep.backend.root}`);
          console.log(`${rep.resources} resource(s)${rep.resources_mode === 'replace' ? `, in place of ${rep.replaced}` : ' added'}`);
          if (rep.example) console.log(`${rep.example.method} ${rep.example.gateway} -> ${rep.example.backend}`);
          rep.warnings.forEach((x) => console.log(`warning: ${x.message}`));
          return;
        }
        case 'mcp-descriptor': {
          const body = flags['from-server']
            ? { from_server: true, ...(typeof flags.subscription === 'string' ? { subscription_id: flags.subscription } : {}) }
            : flags.clear
              ? { content: '' }
              : { content: readFileSync(need(flags.file, '--from-server, -f <file> or --clear'), 'utf8') };
          const r = await call('POST', `${ws(w)}/apis/${need(api, '<api>')}/design/mcp-descriptor${flags['dry-run'] ? '?dry_run=true' : ''}`, body);
          if (OUTPUT !== 'table') return print(flags['dry-run'] ? JSON.parse(r.content || 'null') : r);
          if (r.server) console.log(`listed by ${r.server.info?.name || 'the server'} ${r.server.info?.version || ''}, MCP ${r.server.version}${r.server.era === 'stateless' ? ' (stateless)' : ''}`);
          console.log(
            r.summary
              ? `${flags['dry-run'] ? 'dry run: ' : ''}${r.summary.tools} tool(s), ${r.summary.prompts} prompt(s), ${r.summary.resources} resource(s), ${r.summary.resourceTemplates} resource template(s)${flags['dry-run'] ? '' : ' — in the draft'}`
              : `${flags['dry-run'] ? 'dry run: ' : ''}no descriptor${flags['dry-run'] ? '' : ' — removed from the draft'}`
          );
          return;
        }
        case 'routes': {
          const r = await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/adoptable-routes`);
          if (OUTPUT !== 'table') return print(r);
          if (r.supported === false) console.log('the gateway runs an Otoroshi older than 18.3: it does not adopt routes');
          const { draft } = await call('GET', `${ws(w)}/apis/${api}`);
          const adopted = draft.adoptedRoutes?.ids || [];
          return print(r.routes, [
            ['adopted', (x) => (adopted.includes(x.id) ? 'yes' : '')],
            ['name', 'name'],
            ['answers on', (x) => (x.domains || []).join(' ')],
            ['backend', (x) => (x.targets || []).join(' ')],
            ['state', (x) => (x.present === false ? 'not on the gateway' : x.adopted_by ? `adopted by ${x.adopted_by.name}` : x.api_only === false ? 'not for the apis only' : !x.usable ? 'not usable' : 'ok')],
            ['id', 'id'],
          ]);
        }
        case 'adopt': {
          // the routes named after <api>, adopted by the draft or released from it
          const routes = args.slice(4);
          const { draft } = await call('GET', `${ws(w)}/apis/${need(api, '<api>')}`);
          const before = draft.adoptedRoutes || { ids: [], mount: true };
          if (!routes.length && !flags['own-urls'] && !flags.mount) throw new Error('<route>…: the ids of the routes, or --own-urls / --mount');
          const ids = flags.release ? before.ids.filter((x) => !routes.includes(x)) : [...new Set([...before.ids, ...routes])];
          const mount = flags['own-urls'] ? false : flags.mount ? true : before.mount !== false;
          const r = await call('PUT', `${ws(w)}/apis/${api}/draft`, { ...draft, adoptedRoutes: { ids, mount } });
          if (OUTPUT !== 'table') return print(r);
          console.log(`the draft adopts ${ids.length} route(s), ${mount ? 'under the base url of the api' : 'on their own urls'}`);
          (r.validation?.errors || []).forEach((x) => console.log(`error: ${x.message}`));
          (r.validation?.warnings || []).forEach((x) => console.log(`warning: ${x.message}`));
          return;
        }
        case 'export-snapshot':
          return console.log(JSON.stringify(await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/snapshots/${flags.snapshot || 'deployed'}/promotion`), null, 2));
        case 'snapshots':
          return print(await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/snapshots`), [
            ['number', 'number'],
            ['published', 'published_at'],
            ['by', 'published_by_email'],
            ['comment', 'comment'],
          ]);
        default:
          throw new Error(`unknown apis subcommand ${sub}`);
      }
    }
    case 'apply': {
      need(flags.file, '-f <file>');
      const docs = [];
      for (const f of flags.files || [flags.file]) docs.push(...(await readApiDocs(f)));
      const q = new URLSearchParams();
      if (flags.publish) q.set('publish', 'true');
      if (flags.deploy) q.set('deploy', 'true');
      if (flags['managed-by']) q.set('managed_by', flags['managed-by']);
      if (flags.comment) q.set('comment', flags.comment);
      const res = await call('POST', `${ws(sub)}/apply?${q}`, docs);
      if (OUTPUT !== 'table') return print(res);
      res.forEach((r) => console.log(appliedLine(r)));
      return;
    }
    case 'documents': {
      // every declarative document of a workspace, as apply takes them back
      const docs = await call('GET', `${ws(sub)}/documents${flags.kind ? `?kind=${encodeURIComponent(flags.kind)}` : ''}`);
      const text = OUTPUT === 'json' ? JSON.stringify(docs, null, 2) : docs.map((d) => YAML.stringify(d)).join('---\n');
      if (flags.output && flags.output !== 'json' && flags.output !== 'yaml') return writeFileSync(flags.output, text);
      return console.log(text);
    }
    case 'portal': {
      // the design of a portal as a folder: portal.yaml and the files it names, beside it
      if (sub === 'maintenance') {
        const state = need(a2, 'on|off');
        if (!['on', 'off'].includes(state)) throw new Error('portal maintenance <ws> on|off [--message m] [--message-fr m]');
        const message = Object.fromEntries(Object.entries(flags).filter(([k, v]) => (k === 'message' || k.startsWith('message-')) && typeof v === 'string').map(([k, v]) => [k === 'message' ? 'en' : k.slice('message-'.length), v]));
        const r = await call('PUT', `${ws(a1)}/portal/maintenance`, { enabled: state === 'on', message });
        return console.log(r.enabled ? `the portal is under maintenance: its visitors read the message, its administrators alone sign in` : 'the portal is open');
      }
      const dir = a2 && !String(a2).startsWith('-') ? a2 : 'portal';
      if (sub === 'pull') return console.log(await pullPortal(a1, dir));
      if (sub === 'push') {
        const opts = { publish: !!flags.publish, comment: flags.comment, force: !!flags.force };
        const once = () => pushPortal(a1, dir, opts).then(console.log, (e) => console.error(e.message));
        if (!flags.watch) return console.log(await pushPortal(a1, dir, opts));
        await once();
        console.log(`preview: ${(await call('POST', `${ws(a1)}/portal/preview`)).url}`);
        console.log(`watching ${dir} — every change is pushed to the draft`);
        let timer = null;
        watch(dir, { recursive: true }, () => {
          clearTimeout(timer);
          timer = setTimeout(once, 300);
        });
        return new Promise(() => {});
      }
      if (sub === 'preview') return console.log((await call('POST', `${ws(a1)}/portal/preview`)).url);
      if (sub === 'publish') {
        const v = await call('POST', `${ws(a1)}/portal/publish`, { comment: flags.comment || '' });
        return console.log(`portal ${a1}: version ${v.number} published`);
      }
      if (sub === 'versions')
        return print((await call('GET', `${ws(a1)}/portal/versions`)).items, [
          ['version', 'number'],
          ['mode', 'mode'],
          ['published', 'published_at'],
          ['by', 'published_by_email'],
          ['comment', 'comment'],
        ]);
      throw new Error('portal pull|push|preview|publish|versions');
    }
    case 'policy-groups':
    case 'shared-resources': {
      // the shared objects an api pins at a version: listed, and the apis behind upgraded on demand
      const path = cmd === 'policy-groups' ? 'policy-groups' : 'shared-resources';
      if (cmd === 'shared-resources') {
        const base = `${ws(a1)}/shared-resources`;
        const entityFile = () => {
          const doc = readDocs(need(flags.file, '-f <entity.yaml|json>'))[0];
          if (!doc || typeof doc !== 'object') throw new Error(`${flags.file}: no entity in it`);
          return doc;
        };
        if (sub === 'kinds')
          return print(await call('GET', `${ws(a1)}/shared-entity-kinds`), [
            ['kind', 'kind'],
            ['type', 'type'],
            ['creatable', (k) => (k.excluded ? `no — ${{ product: 'the product makes it', gateway: 'administers the gateway', workspace: 'excluded by the workspace' }[k.excluded]}` : 'yes')],
          ]);
        if (sub === 'exclude' || sub === 'include') {
          const types = args.slice(3);
          if (!types.length) throw new Error(`shared-resources ${sub} <ws> <type>…`);
          const mine = (await call('GET', `${ws(a1)}/shared-entity-kinds`)).filter((k) => k.excluded === 'workspace').map((k) => k.type);
          const excluded = sub === 'exclude' ? [...new Set([...mine, ...types])] : mine.filter((t) => !types.includes(t));
          const kinds = await call('PUT', `${ws(a1)}/shared-entity-kinds`, { excluded });
          return print(kinds.filter((k) => k.excluded === 'workspace'), [['excluded by the workspace', 'kind'], ['type', 'type']]);
        }
        if (sub === 'template') return console.log(YAML.stringify(await call('GET', `${base}/template?type=${encodeURIComponent(need(a2, '<type>'))}`)));
        if (sub === 'create') {
          const body = { name: need(flags.name, '--name <name>'), description: flags.description || '', ...(flags.type ? { kind: 'gateway-entity', type: flags.type } : { kind: 'authorization-server' }), ...(flags.file ? { content: entityFile() } : {}) };
          const res = await call('POST', base, body);
          return console.log(`${res.name} (${res.id}) created — ${flags.type ? 'shared-resources publish writes it to the gateway' : 'publish a version, and the plans can pin it'}`);
        }
        if (['get', 'put', 'publish', 'project', 'delete'].includes(sub)) {
          const ref = need(a2, '<resource>');
          const found = (await call('GET', base)).find((x) => x.id === ref || x.name === ref);
          if (!found) throw new Error(`unknown shared resource ${ref}`);
          if (sub === 'get') return OUTPUT === 'json' ? console.log(JSON.stringify(found.draft, null, 2)) : console.log(YAML.stringify(found.draft));
          if (sub === 'put') {
            await call('PUT', `${base}/${found.id}`, { content: entityFile() });
            return console.log(`${found.name}: draft replaced`);
          }
          if (sub === 'publish') {
            const v = await call('POST', `${base}/${found.id}/publish`, { comment: flags.comment || '' });
            return console.log(`${found.name} v${v.number} published${found.kind === 'gateway-entity' ? ' — written to the gateway' : ''}`);
          }
          if (sub === 'project') {
            const r = await call('POST', `${base}/${found.id}/project`);
            return console.log(`${found.name} v${r.last_version}: ${r.projection?.status === 'synced' ? 'on the gateway' : `${r.projection?.status}${r.projection?.error ? ` — ${r.projection.error}` : ''}`}`);
          }
          await call('DELETE', `${base}/${found.id}`);
          return console.log(`${found.name} deleted${found.kind === 'gateway-entity' && found.last_version ? ', and from the gateway' : ''}`);
        }
      }
      const list = await call('GET', `${ws(a1)}/${path}`);
      if (sub === 'list')
        return print(list, [
          ['name', 'name'],
          ...(cmd === 'shared-resources' ? [['kind', (x) => (x.kind === 'gateway-entity' ? x.entity_type : 'authorization server')]] : []),
          ['version', (x) => (x.last_version ? `v${x.last_version}` : 'draft only')],
          ...(cmd === 'shared-resources' ? [['gateway', (x) => (x.kind === 'gateway-entity' ? x.projection?.status || '' : '')]] : []),
          ['apis', (x) => x.usage.length],
          ['behind', (x) => x.usage.filter((u) => u.behind).length],
        ]);
      if (sub === 'upgrade') {
        const ref = need(a2, cmd === 'policy-groups' ? '<group>' : '<resource>');
        const found = list.find((x) => x.id === ref || x.name === ref);
        if (!found) throw new Error(`unknown ${cmd === 'policy-groups' ? 'policy group' : 'shared resource'} ${ref}`);
        const res = await call('POST', `${ws(a1)}/${path}/${found.id}/upgrade`, { publish: !!flags.publish || !!flags.deploy, deploy: !!flags.deploy });
        if (!res.results.length) return console.log(`${found.name}: no api behind v${res.latest}`);
        return print(res.results, [
          ['api', (r) => `${r.name} ${r.version}`],
          ['from', (r) => `v${r.from.join(', v')}`],
          ['to', (r) => `v${r.to}`],
          ['action', 'action'],
          ['snapshot', (r) => r.snapshot || ''],
          ['note', (r) => r.reason || ''],
        ]);
      }
      throw new Error(cmd === 'shared-resources' ? 'shared-resources list|upgrade|kinds|exclude|include|template|create|get|put|publish|project|delete' : `${cmd} list|upgrade`);
    }
    case 'messages': {
      const base = `${ws(a1)}/conversations`;
      const id = () => need(a2, '<id>');
      if (sub === 'list') {
        const q = new URLSearchParams({ limit: flags.limit || '50', ...(flags.status ? { status: flags.status } : {}), ...(flags.q ? { q: flags.q } : {}) });
        return print((await call('GET', `${base}?${q}`)).items, [['id', 'id'], ['title', 'title'], ['person', 'person_email'], ['about', (c) => c.subject_label || ''], ['team', (c) => c.team_name || 'administrators'], ['status', 'status'], ['unread', (c) => (c.unread ? 'yes' : '')], ['last', (c) => new Date(c.last_message_at).toISOString().slice(0, 16).replace('T', ' ')]]);
      }
      if (sub === 'show') {
        const c = await call('GET', `${base}/${id()}`);
        if (OUTPUT !== 'table') return print(c);
        console.log(`${c.title} — ${c.person_email}${c.subject_label ? `, about ${c.subject_label}` : ''} (${c.status})\n`);
        for (const m of c.messages) console.log(`[${new Date(m.created_at).toISOString().slice(0, 16).replace('T', ' ')}] ${m.side === 'person' ? m.author_email : `${m.author_name || m.author_email} (workspace)`}\n${m.body}\n`);
        return;
      }
      if (sub === 'reply') {
        const body = flags.file ? readFileSync(flags.file, 'utf8') : need(flags.text, '--text <text> or -f <file>');
        await call('POST', `${base}/${id()}/messages`, { body });
        return console.log('answer sent');
      }
      if (sub === 'close' || sub === 'reopen') return console.log(`conversation ${(await call('POST', `${base}/${id()}/${sub}`)).status}`);
      throw new Error('messages list|show|reply|close|reopen');
    }
    case 'decision-endpoints': {
      const base = `${ws(a1)}/decision-endpoints`;
      const id = () => need(a2, '<id>');
      if (sub === 'list' || !sub) return print(await call('GET', base), [['id', 'id'], ['name', 'name'], ['url', 'url'], ['secret', 'secret']]);
      if (sub === 'add') {
        const e = await call('POST', base, { name: need(flags.name, '--name <name>'), url: need(flags.url, '--url <url>') });
        if (OUTPUT !== 'table') return print(e);
        return console.log(`decision endpoint ${e.name} (${e.id}) — its secret, shown this once: ${e.secret}`);
      }
      if (sub === 'edit') return print(await call('PUT', `${base}/${id()}`, { ...(flags.name ? { name: flags.name } : {}), ...(flags.url ? { url: flags.url } : {}) }));
      if (sub === 'secret') return console.log((await call('POST', `${base}/${id()}/secret`)).secret);
      if (sub === 'rotate') return console.log((await call('POST', `${base}/${id()}/rotate`)).secret);
      if (sub === 'remove') {
        await call('DELETE', `${base}/${id()}`);
        return console.log('decision endpoint removed');
      }
      throw new Error('decision-endpoints list|add|edit|secret|rotate|remove');
    }
    case 'webhooks': {
      const base = `${ws(a1)}/webhooks`;
      const id = () => need(a2, '<id>');
      if (sub === 'list')
        return print(await call('GET', base), [['id', 'id'], ['name', 'name'], ['url', 'url'], ['events', (h) => h.types.join(',')], ['state', (h) => (!h.enabled ? `off${h.disabled_reason ? `: ${h.disabled_reason}` : ''}` : h.failing_since ? 'failing' : 'on')], ['waiting', 'pending'], ['failed', 'failed']]);
      if (sub === 'add') {
        const h = await call('POST', base, { url: need(flags.url, '--url <url>'), name: flags.name || '', types: flags.types ? String(flags.types).split(',') : ['*'] });
        if (OUTPUT !== 'table') return print(h);
        return console.log(`webhook ${h.id} created; its secret, to verify its requests: ${h.secret}`);
      }
      if (sub === 'delete') return print(await call('DELETE', `${base}/${id()}`));
      if (sub === 'secret') return console.log((await call('POST', `${base}/${id()}/secret`)).secret);
      if (sub === 'rotate') return console.log(`new secret: ${(await call('POST', `${base}/${id()}/rotate`)).secret}; the previous one signs for a day more`);
      if (sub === 'test') {
        const d = await call('POST', `${base}/${id()}/test`);
        return console.log(d.status === 'succeeded' ? `delivered: the endpoint answered ${d.last_status}` : `not delivered: ${d.last_error}`);
      }
      if (sub === 'deliveries') {
        const q = new URLSearchParams({ limit: flags.limit || '50', ...(flags.status ? { status: flags.status } : {}), ...(flags.q ? { q: flags.q } : {}) });
        return print((await call('GET', `${base}/${id()}/deliveries?${q}`)).items, [['id', 'id'], ['event', 'type'], ['status', 'status'], ['attempts', 'attempts'], ['answer', (d) => d.last_status ?? ''], ['error', (d) => d.last_error || ''], ['at', (d) => new Date(d.created_at).toISOString().slice(0, 16).replace('T', ' ')]]);
      }
      if (sub === 'redeliver') {
        const d = await call('POST', `${base}/${id()}/deliveries/${need(a3, '<delivery>')}/redeliver`);
        return console.log(d.status === 'succeeded' ? 'delivered' : `not delivered: ${d.last_error}`);
      }
      if (sub === 'recover') return console.log(`${(await call('POST', `${base}/${id()}/recover`, { since: need(flags.since, '--since <date>') })).replayed} failed delivery(ies) replayed`);
      throw new Error('webhooks list|add|delete|secret|rotate|test|deliveries|redeliver|recover');
    }
    case 'email': {
      if (sub === 'test') {
        const r = await call('POST', '/settings/email/test', a1 ? { to: a1 } : {});
        if (OUTPUT !== 'table') return print(r);
        return console.log(r.sent ? 'sent' : r.kept ? 'kept: the installation has no transport (email show <id>)' : `not sent: ${r.error}`);
      }
      if (sub === 'deliveries') {
        const q = new URLSearchParams({ limit: flags.limit || '50', ...(flags.q ? { q: flags.q } : {}), ...(flags.status ? { status: flags.status } : {}) });
        const r = await call('GET', `/settings/email/deliveries?${q}`);
        return print(r.items, [['when', (d) => new Date(d.updated_at || d.created_at).toISOString().slice(0, 16).replace('T', ' ')], ['to', 'address'], ['subject', 'subject'], ['kind', 'kind'], ['status', 'status'], ['error', (d) => d.error || ''], ['id', 'id']]);
      }
      // what an email says while it is kept — its links with it; the read is in the audit trail
      if (sub === 'show') {
        const d = await call('GET', `/settings/email/deliveries/${need(a1, '<id>')}`);
        if (OUTPUT !== 'table') return print(d);
        console.log(`To:      ${d.address}\nSubject: ${d.subject}\nStatus:  ${d.status}${d.error ? ` (${d.error})` : ''}\n`);
        return console.log(d.text ?? '(what this email said is no longer kept)');
      }
      throw new Error('email test|deliveries|show');
    }
    case 'announcements': {
      const base = `${ws(a1)}/apis/${need(a2, '<api>')}/announcements`;
      if (sub === 'list') return print(await call('GET', base), [['id', 'id'], ['title', 'title'], ['published', (n) => new Date(n.created_at).toISOString().slice(0, 16).replace('T', ' ')], ['by', (n) => n.author_name || '']]);
      if (sub === 'publish') {
        const body = flags.file ? readFileSync(flags.file, 'utf8') : '';
        const n = await call('POST', base, { title: need(flags.title, '--title <title>'), body, notify: !flags.quiet });
        return console.log(`announcement ${n.id} published${n.told ? `, ${n.told} team(s) of subscribers told` : ''}`);
      }
      if (sub === 'show') {
        const n = await call('GET', `${base}/${need(a3, '<id>')}`);
        return console.log(`# ${n.title}\n\n${n.created_at}${n.author_name ? ` · ${n.author_name}` : ''}\n\n${n.body}`);
      }
      if (sub === 'delete') return print(await call('DELETE', `${base}/${need(a3, '<id>')}`));
      throw new Error('announcements list|show|publish|delete');
    }
    case 'dictionaries': {
      const w = a1;
      const name = a2;
      if (sub === 'list')
        return print(await call('GET', `${ws(w)}/dictionaries`), [
          ['name', 'name'],
          ['source', (d) => (d.source.kind === 'url' ? d.source.url : 'static')],
          ['values', (d) => Object.keys(d.entries || {}).length],
          ['gateway', 'gateway'],
          ['refreshed', (d) => d.refreshed?.status || ''],
        ]);
      if (sub === 'get') {
        const d = await call('GET', `${ws(w)}/dictionaries/${need(name, '<name>')}`);
        if (OUTPUT === 'table') {
          console.log(`${d.name} — ${d.gateway}; read with ${d.expression}`);
          return console.log(JSON.stringify(d.entries, null, 2));
        }
        return print(d);
      }
      if (sub === 'refresh') return print(await call('POST', `${ws(w)}/dictionaries/${need(name, '<name>')}/refresh`), [['name', 'name'], ['refreshed', (d) => d.refreshed?.status], ['error', (d) => d.refreshed?.error || '']]);
      if (sub === 'set') {
        // the values of a static dictionary, from a json file: created, or replaced
        const entries = JSON.parse(readFileSync(need(flags.file, '-f <values.json>'), 'utf8'));
        const existing = await call('GET', `${ws(w)}/dictionaries/${need(name, '<name>')}`).catch(() => null);
        const d = existing
          ? await call('PUT', `${ws(w)}/dictionaries/${existing.id}`, { entries, ...(flags.description ? { description: flags.description } : {}) })
          : await call('POST', `${ws(w)}/dictionaries`, { name, entries, description: flags.description || '' });
        return console.log(`dictionary ${d.name}: ${Object.keys(d.entries).length} values, ${d.projection?.status || 'pending'}`);
      }
      if (sub === 'delete') return print(await call('DELETE', `${ws(w)}/dictionaries/${need(name, '<name>')}`));
      throw new Error('dictionaries list|get|set|refresh|delete');
    }
    case 'subscriptions': {
      if (sub === 'grant') {
        for (const k of ['api', 'plan', 'application'])
          if (typeof flags[k] !== 'string') throw new Error('subscriptions grant <ws> --api id --plan id --application id [--review] [--consumer-pays] [--note n] [--meta k=v,…]');
        const metadata =
          typeof flags.meta === 'string'
            ? Object.fromEntries(
                flags.meta
                  .split(',')
                  .map((kv) => kv.split('='))
                  .filter(([k]) => k && k.trim())
                  .map(([k, ...v]) => [k.trim(), v.join('=').trim()])
              )
            : {};
        const s = await call('POST', `${ws(a1)}/subscriptions`, {
          api_id: flags.api,
          plan_id: flags.plan,
          application_id: flags.application,
          metadata,
          grant: { skip_validation: !flags.review, payment: flags['consumer-pays'] ? 'consumer' : 'offered', note: typeof flags.note === 'string' ? flags.note : '' },
        });
        return OUTPUT !== 'table' ? print(s) : console.log(`${s.id}  ${s.status}`);
      }
      if (sub === 'list') {
        const q = new URLSearchParams();
        if (flags.status) q.set('status', flags.status);
        if (flags.api) q.set('api', flags.api);
        return print(await call('GET', `${ws(a1)}/subscriptions?${q}`), [
          ['id', 'id'],
          ['application', 'application_name'],
          ['api', (s) => `${s.api_name} ${s.api_version}`],
          ['plan', (s) => s.request?.plan_name || s.plan_id],
          ['name', (s) => s.name || ''],
          ['status', 'status'],
          ['ends', (s) => (s.dates?.ending_at ? `${s.dates.ending_at.slice(0, 10)}${s.dates.ending_from === 'term' ? ' (term)' : ''}` : '')],
          ['gateway', (s) => s.projection?.status || ''],
        ]);
      }
      // what a subscription has of its own instead of its plan: its access (models, tools, scopes, channels)
      if (sub === 'overrides') {
        const id = need(a2, '<id>');
        const current = await call('GET', `${ws(a1)}/subscriptions/${id}`);
        const quick = ['models', 'tools', 'scopes', 'channels'].filter((k) => typeof flags[k] === 'string');
        const limits = ['rate', 'daily', 'monthly', 'budget-usd', 'budget-tokens', 'budget-period'].filter((k) => typeof flags[k] === 'string');
        if (!flags.file && !quick.length && !limits.length && !flags.clear) return print({ overrides: current.overrides || {}, access: current.access?.effective, limits: current.limits, key_metadata: current.key_metadata });
        let body = flags.clear ? {} : flags.file ? JSON.parse(readFileSync(flags.file, 'utf8')) : { ...(current.overrides || {}) };
        if (quick.length) {
          const access = { ...(body.access || {}) };
          const list = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
          for (const k of quick) {
            // plan: as its plan; all: every one; else the ones listed
            if (flags[k] === 'plan') delete access[k];
            else if (k === 'scopes') access.scopes = list(flags[k]);
            else access[k] = flags[k] === 'all' ? { mode: 'all' } : { mode: 'selected', selected: list(flags[k]) };
          }
          body = { ...body, access };
        }
        if (limits.length) {
          const UNITS = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
          const n = (v) => (v === '' || v === 'none' ? null : Number(v));
          if (flags.rate === 'plan') delete body.rateLimit;
          else if (typeof flags.rate === 'string') {
            // 50/1s, 2/1m: calls over a window
            const m = /^(\d+)\/(\d+)([smhd])$/.exec(flags.rate);
            if (!m) throw new Error('--rate <calls>/<n><s|m|h|d>, 50/1s for instance, or plan');
            body.rateLimit = { calls: Number(m[1]), windowMs: Number(m[2]) * UNITS[m[3]] };
          }
          if (flags.daily === 'plan' || flags.monthly === 'plan') delete body.quota;
          else if (typeof flags.daily === 'string' || typeof flags.monthly === 'string')
            body.quota = { ...(body.quota || {}), ...(typeof flags.daily === 'string' ? { daily: n(flags.daily) } : {}), ...(typeof flags.monthly === 'string' ? { monthly: n(flags.monthly) } : {}) };
          if ([flags['budget-usd'], flags['budget-tokens']].includes('plan')) delete body.aiBudget;
          else if (['budget-usd', 'budget-tokens', 'budget-period'].some((k) => typeof flags[k] === 'string'))
            body.aiBudget = {
              ...(body.aiBudget || {}),
              ...(typeof flags['budget-usd'] === 'string' ? { usd: n(flags['budget-usd']) } : {}),
              ...(typeof flags['budget-tokens'] === 'string' ? { tokens: n(flags['budget-tokens']) } : {}),
              ...(typeof flags['budget-period'] === 'string' ? { period: flags['budget-period'] } : {}),
            };
        }
        const r = await call('PUT', `${ws(a1)}/subscriptions/${id}/overrides${flags['dry-run'] ? '?dry_run=true' : ''}`, body);
        if (OUTPUT !== 'table') return print(r);
        const own = [...Object.keys(r.overrides?.access || {}), ...Object.keys(r.overrides || {}).filter((k) => k !== 'access')];
        return console.log(r.dry_run ? `its keys would carry ${JSON.stringify(r.key_metadata.after)}` : `subscription ${id}: ${own.length ? `its own ${own.join(', ')}` : 'all of its plan'}${r.resync ? ', its keys synchronised again' : ''}`);
      }
      if (['accept', 'reject', 'suspend', 'resume', 'close', 'resync'].includes(sub)) {
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/${sub}`, { message: flags.message || '' });
        return console.log(`subscription ${r.id || a2}: ${r.status || 'done'}${r.status === 'pending' && r.process ? `, at step ${r.process.at + 1} of ${r.process.steps.length}` : ''}`);
      }
      // where a request validated in steps stands; the step it waits at run again
      if (sub === 'steps') {
        const s = await call('GET', `${ws(a1)}/subscriptions/${need(a2, '<id>')}`);
        if (OUTPUT !== 'table') return print(s.process);
        if (!s.process) return console.log(s.status === 'pending' ? 'waiting for the review of the team' : `no steps: ${s.status}`);
        console.log(`${s.status}${s.status === 'pending' ? `, at step ${s.process.at + 1} of ${s.process.steps.length}, expires ${s.process.expires_at}` : ''}`);
        return print(
          s.process.steps.map((st, i) => ({ ...st, ...s.process.states[i] })),
          [['#', (x) => s.process.steps.indexOf(s.process.steps.find((y) => y.id === x.id)) + 1], ['kind', 'kind'], ['name', 'name'], ['status', 'status'], ['by', (x) => (x.by ? `${x.by}${x.instead ? ' (in its place)' : ''}` : '')], ['message', (x) => x.error || x.message || '']]
        );
      }
      if (sub === 'retry-step') {
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/step/retry`);
        return console.log(`subscription ${r.id}: ${r.status}${r.process ? `, step ${r.process.at + 1} run again` : ''}`);
      }
      if (sub === 'own-metadata') {
        const id = need(a2, '<id>');
        const current = await call('GET', `${ws(a1)}/subscriptions/${id}`);
        const pairs = (v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
        if (!flags.file && !flags.set && !flags.unset && !flags.clear) return print({ own_metadata: current.own_metadata || {}, key_metadata: current.key_metadata });
        let body = flags.clear ? {} : flags.file ? JSON.parse(readFileSync(flags.file, 'utf8')) : { ...(current.own_metadata || {}) };
        for (const p of pairs(flags.set)) {
          const at = p.indexOf('=');
          if (at < 1) throw new Error('--set name=value,…');
          body[p.slice(0, at)] = p.slice(at + 1);
        }
        for (const n of pairs(flags.unset)) delete body[n];
        const r = await call('PUT', `${ws(a1)}/subscriptions/${id}/own-metadata${flags['dry-run'] ? '?dry_run=true' : ''}`, body);
        if (OUTPUT !== 'table') return print(r);
        return console.log(r.dry_run ? `its keys would carry ${JSON.stringify(r.key_metadata.after)}` : `subscription ${id}: ${Object.keys(r.own_metadata || {}).join(', ') || 'no metadata'} of its own on its keys${r.resync ? ', its keys synchronised again' : ''}`);
      }
      if (sub === 'budget') {
        const id = need(a2, '<id>');
        const base = `${ws(a1)}/subscriptions/${id}/budget`;
        if (flags.reset) await call('POST', `${base}/reset`);
        if (flags['top-up']) await call('POST', `${base}/top-ups`);
        if (flags['cancel-top-ups']) await call('DELETE', `${base}/top-ups`);
        const b = await call('GET', base);
        if (OUTPUT !== 'table') return print(b);
        if (!b.budget) return console.log(`subscription ${id}: no AI budget`);
        const c = b.consumption;
        const line = (k, v) => (v?.allowed ? `${k}: ${v.used} of ${v.allowed} (${v.remaining} left)` : v ? `${k}: ${v.used}, no limit` : null);
        console.log(`${b.budget.name || b.budget.id} (${b.budget.source}, ${b.budget.blocking ? 'refused over it' : 'served over it'})`);
        if (b.period) console.log(`period: ${b.period.start} → ${b.period.end}`);
        console.log(c ? [line('tokens', c.tokens), line('dollars', c.usd)].filter(Boolean).join(' · ') : 'the gateway does not say what it spent');
        if (b.budget.top_ups || c?.top_ups?.taken) console.log(`top-ups: ${c?.top_ups?.taken || 0}${b.budget.top_ups ? ` of ${b.budget.top_ups.max}` : ''}`);
        if (b.usage) {
          console.log(`calls this period: ${b.usage.calls} · ${b.usage.input_tokens} tokens in, ${b.usage.output_tokens} out · $${b.usage.usd.toFixed(4)}`);
          if (b.usage.models.length) print(b.usage.models, [['model', 'model'], ['provider', 'provider'], ['calls', 'calls'], ['tokens', (m) => m.input_tokens + m.output_tokens], ['usd', (m) => m.usd.toFixed(4)]]);
        }
        return;
      }
      if (sub === 'usage') {
        const u = await call('GET', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/usage`);
        if (OUTPUT !== 'table') return print(u);
        console.log(`${u.sent} calls sent · ${u.pending} waiting · ${u.failed} refused`);
        return print(u.reports, [['at', 'created_at'], ['calls', 'value'], ['meter', 'meter_event_name'], ['status', 'status'], ['error', (r) => r.error || ''], ['id', 'id']]);
      }
      if (sub === 'name') {
        const name = need(a3, '<name|none>');
        const r = await call('PUT', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/name`, { name: name === 'none' ? null : name });
        return console.log(r.name ? `subscription ${r.id}: named ${r.name}` : `subscription ${r.id}: no name`);
      }
      if (sub === 'ending') {
        const at = need(a3, '<date|none>');
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/ending`, { at: at === 'none' ? null : at });
        return console.log(`subscription ${r.id}: ${r.status}${r.dates?.ending_at ? `, ends on ${r.dates.ending_at}` : ', no end date'}`);
      }
      if (sub === 'renew') {
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/renew`, {});
        if (OUTPUT !== 'table') return print(r);
        return console.log(`subscription ${r.id}: ${r.status}, renewed until ${r.dates?.ending_at} (${(r.renewals || []).length} renewal${(r.renewals || []).length > 1 ? 's' : ''})`);
      }
      if (sub === 'renewal') {
        const decision = need(a3, 'accept|decline');
        if (!['accept', 'decline'].includes(decision)) throw new Error('subscriptions renewal <ws> <id> accept|decline');
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/renewal/decision`, { accept: decision === 'accept', message: flags.message || '' });
        if (OUTPUT !== 'table') return print(r);
        if (r.pending_renewal) return console.log(`subscription ${r.id}: the renewal waits for its payment`);
        return console.log(`subscription ${r.id}: ${decision === 'accept' ? `renewed until ${r.dates?.ending_at}` : 'renewal declined'}`);
      }
      if (sub === 'transfer') {
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/transfer`, { plan_id: need(flags.plan, '--plan'), api_id: flags.api });
        if (OUTPUT !== 'table') return print(r);
        // a move that waits — for the consumer's consent, or for a payment — has not happened yet
        if (r.pending_transfer) return console.log(`subscription ${r.id}: the move to plan ${r.pending_transfer.to?.plan_id || flags.plan} waits (${r.pending_transfer.status}), still on plan ${r.plan_id}`);
        return console.log(`subscription ${r.id} is now on plan ${r.plan_id}`);
      }
      throw new Error(`unknown subscriptions subcommand ${sub}`);
    }
    case 'applications': {
      // a member by their id or their email
      const userOf = async (v) => {
        const id = /@/.test(v) ? (await call('GET', `${ws(a1)}/members`)).find((m) => m.email === v)?.id : v;
        if (!id) throw new Error(`no member ${v} in this workspace`);
        return id;
      };
      if (sub === 'create') {
        if (typeof flags.name !== 'string') throw new Error('applications create <ws> --name n [--team t] [--for-user email|id]');
        const body = { name: flags.name, ...(typeof flags.team === 'string' ? { team_id: flags.team } : {}) };
        if (typeof flags['for-user'] === 'string') body.for_user = await userOf(flags['for-user']);
        const app = await call('POST', `${ws(a1)}/applications`, body);
        return OUTPUT !== 'table' ? print(app) : console.log(`${app.id}  ${app.name}`);
      }
      if (sub === 'move') {
        const r = await call('POST', `${ws(a1)}/applications/${need(a2, '<app>')}/move`, { team_id: need(a3, '<team>') });
        return OUTPUT !== 'table' ? print(r) : console.log(`${r.name} moved to ${r.team_name}, with its subscriptions and their keys`);
      }
      const q = new URLSearchParams();
      if (typeof flags.user === 'string') q.set('user', await userOf(flags.user));
      return print(await call('GET', `${ws(a1)}/applications?${q}`), [
        ['id', 'id'],
        ['name', 'name'],
        ['team', 'team_name'],
        ['client_id', 'client_id'],
        ['keys', (r) => (r.shared_credential ? 'one for every api' : 'one per subscription')],
        ['subs', 'active_subscriptions'],
      ]);
    }
    case 'drift': {
      await call('POST', `${ws(sub)}/drift`);
      return print(await call('GET', `${ws(sub)}/drift`), [
        ['status', 'status'],
        ['kind', 'otoroshi_kind'],
        ['object', (r) => r.label || r.entity_id],
        ['changes', (r) => (r.diff || []).map((d) => d.path).join(', ')],
      ]);
    }
    case 'audit': {
      const q = new URLSearchParams();
      for (const k of ['q', 'action', 'from', 'to']) if (typeof flags[k] === 'string') q.set(k, flags[k]);
      if (['csv', 'xlsx', 'json-all'].includes(OUTPUT)) {
        q.set('format', OUTPUT === 'json-all' ? 'json' : OUTPUT);
        const res = await fetch(`${URL_BASE}/api${ws(sub)}/audit/export?${q}`, { headers: { authorization: `Bearer ${TOKEN}` } });
        if (!res.ok) throw new Error(`${res.status} ${(await res.json().catch(() => ({}))).error || ''}`);
        const target = typeof flags.out === 'string' ? flags.out : /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || `audit.${q.get('format')}`;
        writeFileSync(target, new Uint8Array(await res.arrayBuffer()));
        return console.error(`written: ${target} — ${res.headers.get('x-apim-exported')} events${res.headers.get('x-apim-truncated') === 'true' ? ' (the 50 000 most recent: narrow the period for the others)' : ''}`);
      }
      q.set('limit', flags.limit || 50);
      return print((await call('GET', `${ws(sub)}/audit?${q}`)).items, [
        ['at', 'at'],
        ['actor', (e) => e.actor?.email],
        ['action', 'action'],
        ['summary', 'summary'],
      ]);
    }
    case 'promote': {
      const opts = { dry_run: !!flags['dry-run'], deploy: !!flags.deploy, replace_draft: !!flags['replace-draft'] };
      if (flags.file) {
        const doc = JSON.parse(readFileSync(flags.file, 'utf8'));
        return printPromotion(await call('POST', `${ws(sub)}/promotions`, { document: doc, ...opts }));
      }
      // from this installation to the next one
      const to = need(flags.to, '--to <url of the next installation>').replace(/\/$/, '');
      const doc = await call('GET', `${ws(sub)}/apis/${need(a1, '<api>')}/snapshots/${flags.snapshot || 'deployed'}/promotion`);
      const target = `/workspaces/${flags['to-workspace'] || sub}/promotions`;
      return printPromotion(await callAt(to, need(flags['to-token'] || process.env.APIM_TO_TOKEN, '--to-token (or APIM_TO_TOKEN)'), 'POST', target, { document: doc, ...opts }));
    }
    case 'export': {
      // its secrets sealed with a passphrase — from APIM_EXPORT_PASSPHRASE rather than the command line —, or left out
      const passphrase = typeof flags.passphrase === 'string' ? flags.passphrase : process.env.APIM_EXPORT_PASSPHRASE || null;
      const doc = passphrase ? await call('POST', `${ws(sub)}/export`, { passphrase }) : await call('GET', `${ws(sub)}/export`);
      return console.log(JSON.stringify(doc, null, 2));
    }
    case 'import': {
      const doc = JSON.parse(readFileSync(need(flags.file, '-f <file>'), 'utf8'));
      const passphrase = typeof flags.passphrase === 'string' ? flags.passphrase : process.env.APIM_EXPORT_PASSPHRASE || null;
      const r = await call('POST', `${ws(sub)}/import`, { document: doc, passphrase });
      if (OUTPUT !== 'table') return print(r);
      console.log(Object.entries(r.imported).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', '));
      if (r.accounts_created.length) console.log(`accounts made, without a password: ${r.accounts_created.join(', ')}`);
      const toWrite = [...r.to_write_to_the_gateway.shared_entities, ...r.to_write_to_the_gateway.dictionaries];
      if (toWrite.length) console.log(`not written to the gateway yet: ${toWrite.join(', ')}`);
      if (r.catalogs_disabled.length) console.log(`catalogs disabled: ${r.catalogs_disabled.join(', ')}`);
      return;
    }
    default:
      throw new Error(`unknown command ${cmd}\n\n${HELP}`);
  }
}

main().catch((e) => {
  console.error(`error: ${e.message}`);
  process.exit(1);
});
