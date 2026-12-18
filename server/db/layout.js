// Where the two databases of the product are: the application one and the analytics one — two databases, or one
// database and two schemas. Each connection works in its schema (its search_path); without one, in the default
// schema of the server (public). The analytics given no url of their own go to the application database: in a schema
// of their own, `analytics`, unless one is given. Two in the same database and the same schema would mix their tables
// and their migrations: refused, saying why.

const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;
export const DEFAULT_ANALYTICS_SCHEMA = 'analytics';

// a database by its server and its name: two urls that differ by their user or their options are the same one
function databaseOf(url) {
  try {
    const u = new URL(String(url));
    return `${u.hostname.toLowerCase()}:${u.port || '5432'}/${decodeURIComponent(u.pathname.replace(/^\//, '')) || decodeURIComponent(u.username)}`;
  } catch {
    return String(url || '');
  }
}

export function sameDatabase(a, b) {
  return !!a && !!b && databaseOf(a) === databaseOf(b);
}

function schemaOf(value, variable) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (!SCHEMA.test(s)) throw Object.assign(new Error(`${variable}: ${s} is not a schema name — lowercase letters, digits and underscores, a letter or an underscore first, 63 at most`), { config: true });
  return s;
}

export function databaseLayout({ app, analytics, appSchema = '', analyticsSchema = '' } = {}) {
  const appUrl = app || null;
  const analyticsUrl = analytics || appUrl;
  const a = schemaOf(appSchema, 'APIM_DATABASE_SCHEMA');
  let an = schemaOf(analyticsSchema, 'APIM_ANALYTICS_DATABASE_SCHEMA');
  const one = sameDatabase(appUrl, analyticsUrl);
  if (one && (a || 'public') === (an || 'public')) {
    if (an) throw Object.assign(new Error(`the application and the analytics are in the same database and the same schema (${an}): give them two schemas — APIM_DATABASE_SCHEMA, APIM_ANALYTICS_DATABASE_SCHEMA`), { config: true });
    an = DEFAULT_ANALYTICS_SCHEMA;
  }
  return { one, app: { url: appUrl, schema: a }, analytics: { url: analyticsUrl, schema: an } };
}
