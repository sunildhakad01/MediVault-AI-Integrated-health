-- Rows that Phase 2 migrations could not attribute or convert (read-only).
--   docker compose -f compose.yml -f compose.dev.yml exec -T postgres psql -U medivault -d medivault -f - < scripts/db/quarantine-report.sql
SELECT migration, "tableName", "columnName", issue, count(*) AS rows, min("createdAt") AS first_logged
  FROM data_quality_issues
 WHERE "resolvedAt" IS NULL
 GROUP BY 1, 2, 3, 4
 ORDER BY 1, 2;

SELECT 'quarantine tenant rows' AS what, t.tbl, t.n
  FROM (SELECT 'appointments' AS tbl, count(*) AS n FROM appointments WHERE "hospitalId" = 'quarantine-unattributed'
        UNION ALL SELECT 'prescriptions', count(*) FROM prescriptions WHERE "hospitalId" = 'quarantine-unattributed'
        UNION ALL SELECT 'ratings', count(*) FROM ratings WHERE "hospitalId" = 'quarantine-unattributed') t
 WHERE t.n > 0;
