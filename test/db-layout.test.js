// Where the two databases of the product are: two databases as before, or one database and two schemas — the
// analytics given no url of their own in the schema `analytics` of the application one; the same schema twice
// refused; a schema name checked before it reaches SQL.

import { describe, test, expect } from 'bun:test';
import { databaseLayout, sameDatabase } from '../server/db/layout.js';

const APP = 'postgres://apim:secret@db.internal:5432/apim';

describe('the databases of the product', () => {
  test('two databases: as before, each in the default schema', () => {
    expect(databaseLayout({ app: APP, analytics: 'postgres://apim:secret@db.internal:5432/apim_analytics' })).toEqual({
      one: false,
      app: { url: APP, schema: null },
      analytics: { url: 'postgres://apim:secret@db.internal:5432/apim_analytics', schema: null },
    });
  });

  test('one database: the analytics in a schema of their own, given or `analytics`', () => {
    expect(databaseLayout({ app: APP })).toMatchObject({ one: true, app: { schema: null }, analytics: { url: APP, schema: 'analytics' } });
    // the same database by another url — another user, other options
    expect(databaseLayout({ app: APP, analytics: 'postgres://reader@DB.internal/apim?sslmode=require' })).toMatchObject({ one: true, analytics: { schema: 'analytics' } });
    expect(databaseLayout({ app: APP, appSchema: 'apim', analyticsSchema: 'apim_analytics' })).toMatchObject({ one: true, app: { schema: 'apim' }, analytics: { schema: 'apim_analytics' } });
    expect(databaseLayout({ app: APP, appSchema: 'public' })).toMatchObject({ analytics: { schema: 'analytics' } });
  });

  test('the same schema twice in one database, or a name that is not one: refused', () => {
    expect(() => databaseLayout({ app: APP, analyticsSchema: 'public' })).toThrow('give them two schemas');
    expect(() => databaseLayout({ app: APP, appSchema: 'apim', analyticsSchema: 'apim' })).toThrow('give them two schemas');
    expect(() => databaseLayout({ app: APP, appSchema: 'apim; drop table x' })).toThrow('APIM_DATABASE_SCHEMA: apim; drop table x is not a schema name');
    expect(() => databaseLayout({ app: APP, analyticsSchema: 'Analytics' })).toThrow('APIM_ANALYTICS_DATABASE_SCHEMA');
  });

  test('a database is its server and its name', () => {
    expect(sameDatabase(APP, 'postgres://other:pw@db.internal/apim')).toBe(true);
    expect(sameDatabase(APP, 'postgres://apim:secret@db.internal:5433/apim')).toBe(false);
    expect(sameDatabase(APP, 'postgres://apim:secret@db.internal:5432/apim2')).toBe(false);
    expect(sameDatabase(APP, null)).toBe(false);
  });
});
