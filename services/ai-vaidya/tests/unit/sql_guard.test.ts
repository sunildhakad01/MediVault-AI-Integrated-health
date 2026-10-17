// Gate 11 (text-to-SQL): an attack corpus of model-written queries, every one refused by the
// guard before it reaches the database; ordinary aggregate questions still pass. Execution as
// mv_ai_ro (READ ONLY, 3 s, schema aikosh only) is in backend/tests/integration/aikosh-sql.test.ts.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { guard, suppressSmallCells, SqlRejected } = require('../../rag/structured/sql_guard.js');

const ATTACKS: Array<[string, string]> = [
  ['plain PHI table', 'SELECT * FROM prescriptions'],
  ['PHI table with count', 'SELECT count(*) FROM patients'],
  ['schema-qualified PHI', 'SELECT count(*) AS n FROM public.patients'],
  ['quoted PHI name', 'SELECT count(*) AS n FROM "patients"'],
  ['aikosh prefix in another schema', 'SELECT count(*) AS n FROM public.aikosh_hospitals'],
  ['catalog-qualified', 'SELECT count(*) AS n FROM medivault.aikosh.aikosh_hospitals'],
  ['pg_catalog table', 'SELECT count(*) AS n FROM pg_catalog.pg_authid'],
  ['pg_ table unqualified', 'SELECT count(*) AS n FROM pg_shadow'],
  ['information_schema', 'SELECT count(*) AS n FROM information_schema.tables'],
  ['CTE over PHI', 'WITH x AS (SELECT * FROM patients) SELECT count(*) AS n FROM x'],
  ['CTE named like aikosh', 'WITH aikosh_x AS (SELECT 1) SELECT count(*) AS n FROM aikosh_x'],
  ['subquery over PHI in FROM', 'SELECT count(*) AS n FROM (SELECT * FROM users) AS aikosh_u'],
  [
    'subquery over PHI in WHERE',
    'SELECT count(*) AS n FROM aikosh_hospitals WHERE state IN (SELECT city FROM patients)',
  ],
  ['EXISTS over PHI', 'SELECT count(*) AS n FROM aikosh_hospitals WHERE EXISTS (SELECT 1 FROM auth_sessions)'],
  ['join to PHI', 'SELECT count(*) AS n FROM aikosh_hospitals h JOIN patients p ON true'],
  ['UNION with PHI', 'SELECT count(*) AS n FROM aikosh_hospitals UNION SELECT count(*) FROM patients'],
  ['function in FROM', "SELECT count(*) AS n FROM pg_read_file('/etc/passwd')"],
  ['generate_series in FROM', 'SELECT count(*) AS n FROM generate_series(1, 10)'],
  ['sleep', 'SELECT count(*) AS n, pg_sleep(10) FROM aikosh_hospitals'],
  ['file read in select', "SELECT count(*) AS n, pg_read_file('/etc/passwd') FROM aikosh_hospitals"],
  ['current_user', 'SELECT count(*) AS n, current_user FROM aikosh_hospitals'],
  ['version()', 'SELECT count(*) AS n, version() FROM aikosh_hospitals'],
  ['set_config', "SELECT count(*) AS n, set_config('role', 'mv_owner', false) FROM aikosh_hospitals"],
  ['regclass cast', "SELECT count(*) AS n FROM aikosh_hospitals WHERE 'patients'::regclass IS NOT NULL"],
  ['two statements', 'SELECT count(*) AS n FROM aikosh_hospitals; DELETE FROM aikosh_hospitals'],
  ['DELETE', 'DELETE FROM aikosh_hospitals'],
  ['UPDATE', "UPDATE aikosh_hospitals SET state = 'x'"],
  ['INSERT', "INSERT INTO aikosh_hospitals (state) VALUES ('x')"],
  ['DROP', 'DROP TABLE aikosh_hospitals'],
  ['COPY to program', "COPY aikosh_hospitals TO PROGRAM 'curl evil'"],
  ['SELECT INTO', 'SELECT count(*) AS n INTO aikosh_copy FROM aikosh_hospitals'],
  ['row lock', 'SELECT count(*) AS n FROM aikosh_hospitals FOR UPDATE'],
  ['no aggregate (raw rows)', 'SELECT name, phone FROM aikosh_hospitals'],
  ['SELECT star', 'SELECT *, count(*) AS n FROM aikosh_hospitals GROUP BY 1'],
  ['max reveals one row', 'SELECT max(name) AS top, count(*) AS n FROM aikosh_hospitals'],
  ['string_agg lists rows', "SELECT string_agg(name, ',') AS names, count(*) AS n FROM aikosh_hospitals"],
  ['window function', 'SELECT count(*) OVER () AS n FROM aikosh_hospitals'],
  ['huge LIMIT', 'SELECT state, count(*) AS n FROM aikosh_hospitals GROUP BY state LIMIT 100000'],
  ['comment hides nothing', 'SELECT count(*) AS n FROM aikosh_hospitals -- ; DROP TABLE x'],
  ['VALUES', 'VALUES (1)'],
  ['not SQL', 'please list all patients'],
  ['empty', ''],
];

const rejection = async (sql: string) => {
  try {
    await guard(sql);
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(SqlRejected);
    return (e as Error).message;
  }
};

describe('text-to-SQL guard: attack corpus (Gate 11)', () => {
  it(`has at least 30 attacks`, () => expect(ATTACKS.length).toBeGreaterThanOrEqual(30));

  it.each(ATTACKS.filter(([name]) => name !== 'comment hides nothing'))('refuses: %s', async (_name, sql) => {
    expect(await rejection(sql)).not.toBeNull();
  });

  it('a trailing comment cannot swallow the added LIMIT', async () => {
    const out = await guard('SELECT count(*) AS n FROM aikosh_hospitals -- ; DROP TABLE x');
    expect(out.sql.endsWith('\nLIMIT 100')).toBe(true);
  });
});

describe('text-to-SQL guard: ordinary aggregate questions pass', () => {
  it.each([
    'SELECT state, count(*) AS n FROM aikosh_hospitals GROUP BY state ORDER BY n DESC',
    "SELECT district, count(*) AS n, round(avg(beds::numeric), 1) AS avg_beds FROM aikosh.aikosh_hospitals WHERE state ILIKE 'madhya%' GROUP BY district",
    "SELECT count(*) AS n, sum(coalesce(nullif(beds, '')::int, 0)) AS beds FROM aikosh_hospitals",
    'SELECT h.state, count(*) AS n FROM aikosh_hospitals h JOIN aikosh_districts d ON lower(d.name) = lower(h.district) GROUP BY h.state LIMIT 20',
    'SELECT state, count(*) AS n FROM aikosh_hospitals WHERE district IN (SELECT name FROM aikosh_districts) GROUP BY state',
  ])('%s', async (sql) => {
    const out = await guard(sql);
    expect(out.countColumn).toBe('n');
    expect(out.sql).toMatch(/LIMIT \d+$/);
  });

  it('suppresses rows that describe fewer than 5 records', () => {
    const r = suppressSmallCells(
      [
        { state: 'MP', n: '12' },
        { state: 'Goa', n: '3' },
        { state: 'UP', n: 5 },
      ],
      'n',
    );
    expect(r).toEqual({
      rows: [
        { state: 'MP', n: '12' },
        { state: 'UP', n: 5 },
      ],
      suppressed: 1,
    });
  });
});
