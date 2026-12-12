-- The courier as the desk's eyes at the bazaar: what ran out comes off sale by itself, and a fresh
-- scale photo or a courier at the stall answers «Покажите товар».
-- AlterTable
ALTER TABLE "automation_policies" ADD COLUMN     "sensors" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "hiddenUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "weighedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "product_looks" ADD COLUMN     "source" TEXT;

-- CreateIndex
CREATE INDEX "order_items_productId_weighedAt_idx" ON "order_items"("productId", "weighedAt");


-- Already-answered asks were answered by the desk: nobody else could, before this.
UPDATE "product_looks" SET "source" = 'desk' WHERE "photoUrl" IS NOT NULL;

ALTER TABLE "product_looks" ADD CONSTRAINT "product_looks_source_check" CHECK (("source" IS NULL) = ("photoUrl" IS NULL) AND ("source" IS NULL OR "source" IN ('desk', 'scale', 'courier')));
