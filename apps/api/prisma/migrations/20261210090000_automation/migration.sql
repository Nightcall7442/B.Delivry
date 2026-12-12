-- The desk's autopilot: per-tenant rules, and the machine's decisions beside a person's.
-- CreateTable
CREATE TABLE "automation_policies" (
    "tenantId" TEXT NOT NULL,
    "orderConfirm" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_policies_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "automation_decisions" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "reasons" JSONB NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "readyAt" TIMESTAMP(3),
    "dueAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "humanVerdict" TEXT,
    "humanAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "automation_decisions_tenantId_kind_createdAt_idx" ON "automation_decisions"("tenantId", "kind", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "automation_decisions_kind_subjectId_key" ON "automation_decisions"("kind", "subjectId");


-- Only the known words: the statistics count them, and a typo would hide a decision from them.
ALTER TABLE "automation_decisions" ADD CONSTRAINT "automation_decisions_mode_check" CHECK ("mode" IN ('shadow', 'live'));
ALTER TABLE "automation_decisions" ADD CONSTRAINT "automation_decisions_verdict_check" CHECK ("verdict" IN ('confirm', 'review', 'wait'));
ALTER TABLE "automation_decisions" ADD CONSTRAINT "automation_decisions_human_check" CHECK (("humanVerdict" IS NULL) = ("humanAt" IS NULL) AND ("humanVerdict" IS NULL OR "humanVerdict" IN ('confirm', 'cancel')));
