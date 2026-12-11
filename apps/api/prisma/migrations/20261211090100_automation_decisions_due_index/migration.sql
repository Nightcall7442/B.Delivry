-- The minute sweep reads overdue deadlines. Built without locking writes, so alone in its file:
-- CONCURRENTLY cannot run inside a transaction block.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "automation_decisions_tenantId_dueAt_idx" ON "automation_decisions"("tenantId", "dueAt");
