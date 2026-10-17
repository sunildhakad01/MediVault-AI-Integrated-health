// Phase 11.4 (B-15): AI-Vaidya's text-to-SQL runs as mv_ai_ro. The guarded path answers an
// aggregate question with small cells suppressed; and even SQL that bypassed the guard could
// not read an application table, write, or run longer than 3 s under that role.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { startTestDb, type TestDb } from './helpers/db.ts';

// The service's own modules and its pg driver (a dependency of services/ai-vaidya, not the API).
const service = createRequire(new URL('../../../services/ai-vaidya/package.json', import.meta.url));
const { runGuarded } = service('./rag/structured/sql_guard.js');
const pg = service('pg');

let db: TestDb;

beforeAll(async () => {
  db = await startTestDb();
  await db.su.$executeRawUnsafe(
    'CREATE TABLE aikosh.aikosh_hospitals (state text, district text, name text, beds text)',
  );
  await db.su.$executeRawUnsafe(
    `INSERT INTO aikosh.aikosh_hospitals VALUES
       ('Madhya Pradesh','Indore','A','120'),('Madhya Pradesh','Indore','B','80'),
       ('Madhya Pradesh','Bhopal','C','200'),('Madhya Pradesh','Bhopal','D','60'),
       ('Madhya Pradesh','Ujjain','E','40'),('Madhya Pradesh','Ujjain','F','30'),
       ('Goa','North Goa','G','90'),('Goa','South Goa','H','70')`,
  );
  // load_csv.js runs as the owner, whose default privileges grant mv_ai_ro SELECT; here the
  // table was made by the superuser, so grant it the same way.
  await db.su.$executeRawUnsafe('GRANT SELECT ON aikosh.aikosh_hospitals TO mv_ai_ro');
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

const raw = async (sql: string) => {
  const c = new pg.Client({ connectionString: db.urlFor('mv_ai_ro') }) as {
    connect(): Promise<void>;
    query(sql: string): Promise<unknown>;
    end(): Promise<void>;
  };
  await c.connect();
  try {
    return await c.query(sql);
  } finally {
    await c.end();
  }
};
const pgCode = async (sql: string) => {
  try {
    await raw(sql);
    return 'OK';
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe('text-to-SQL execution (mv_ai_ro)', () => {
  test('an aggregate question: answered, cells under 5 suppressed, LIMIT added', async () => {
    const out = await runGuarded(
      'SELECT state, count(*) AS n, sum(beds::int) AS beds FROM aikosh_hospitals GROUP BY state ORDER BY state',
      db.urlFor('mv_ai_ro'),
    );
    expect(out.rows).toEqual([{ state: 'Madhya Pradesh', n: '6', beds: '530' }]);
    expect(out.suppressed).toBe(1);
    expect(out.sql).toMatch(/\nLIMIT 100$/);
  });

  test('the guard refuses before the database is reached', async () => {
    await expect(runGuarded('SELECT count(*) AS n FROM patients', db.urlFor('mv_ai_ro'))).rejects.toThrow(
      /relation not allowed/,
    );
  });

  test('defence in depth: as mv_ai_ro, unguarded SQL cannot read the application, write, or run long', async () => {
    expect(await pgCode('SELECT count(*) FROM public.patients')).toBe('42501'); // permission denied
    expect(await pgCode('SELECT count(*) FROM public.users')).toBe('42501');
    expect(await pgCode("INSERT INTO aikosh.aikosh_hospitals VALUES ('x','y','z','1')")).toBe('25006'); // read-only
    expect(await pgCode('SELECT pg_sleep(4)')).toBe('57014'); // statement_timeout 3 s
  }, 30_000);
});
