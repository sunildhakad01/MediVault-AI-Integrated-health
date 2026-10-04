-- Phase 7.5: the API reads migration state for /health/ready; it must not be able to write
-- it (default privileges had granted INSERT/UPDATE on _prisma_migrations to mv_app).
-- rollback: GRANT INSERT, UPDATE ON "_prisma_migrations" TO mv_app;
REVOKE INSERT, UPDATE, DELETE ON "_prisma_migrations" FROM mv_app;
GRANT SELECT ON "_prisma_migrations" TO mv_app;
