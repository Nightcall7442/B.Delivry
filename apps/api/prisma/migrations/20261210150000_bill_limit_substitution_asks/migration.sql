-- The customer's bill limit for weighed goods, and «Позвонить мне» answered in the app instead of
-- on the phone.
-- AlterTable
ALTER TABLE "automation_policies" ADD COLUMN     "substitutions" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "maxTotal" INTEGER;

-- CreateTable
CREATE TABLE "substitution_asks" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "courierId" TEXT NOT NULL,
    "fallback" TEXT NOT NULL,
    "answer" TEXT,
    "answeredBy" TEXT,
    "answeredAt" TIMESTAMP(3),
    "dueAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "substitution_asks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "substitution_asks_orderItemId_key" ON "substitution_asks"("orderItemId");

-- CreateIndex
CREATE INDEX "substitution_asks_orderId_idx" ON "substitution_asks"("orderId");

-- CreateIndex
CREATE INDEX "substitution_asks_tenantId_createdAt_idx" ON "substitution_asks"("tenantId", "createdAt");

-- AddForeignKey
ALTER TABLE "substitution_asks" ADD CONSTRAINT "substitution_asks_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "substitution_asks" ADD CONSTRAINT "substitution_asks_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "order_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "substitution_asks" ADD CONSTRAINT "substitution_asks_fallback_check" CHECK ("fallback" IN ('REPLACE', 'REMOVE'));

-- An answer comes whole: what, by whom, when — or none of it.
ALTER TABLE "substitution_asks" ADD CONSTRAINT "substitution_asks_answer_check" CHECK (
  ("answer" IS NULL AND "answeredBy" IS NULL AND "answeredAt" IS NULL)
  OR ("answer" IN ('REPLACE', 'REMOVE')
      AND "answeredBy" IN ('customer', 'desk', 'timeout')
      AND "answeredAt" IS NOT NULL)
);

-- A negative limit is a bug, not a choice.
ALTER TABLE "orders" ADD CONSTRAINT "orders_max_total_check" CHECK ("maxTotal" IS NULL OR "maxTotal" >= 0);
