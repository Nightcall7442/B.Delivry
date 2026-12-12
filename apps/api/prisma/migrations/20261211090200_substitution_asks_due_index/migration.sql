-- The minute sweep reads unanswered questions past their time. Built without locking writes, so
-- alone in its file: CONCURRENTLY cannot run inside a transaction block.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "substitution_asks_tenantId_answer_dueAt_idx" ON "substitution_asks"("tenantId", "answer", "dueAt");
