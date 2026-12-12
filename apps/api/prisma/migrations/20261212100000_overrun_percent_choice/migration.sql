-- The customer's bill-limit choice (percent of the weighed lines), kept on the order and on a cart
-- subscription, so a repeat or a subscription's order holds them to the same «Не дороже» / +10% /
-- +20%. Nullable, no default: adding the columns rewrites nothing, and the rows from before read
-- as «the default».
-- AlterTable
ALTER TABLE "orders" ADD COLUMN "overrunPercent" INTEGER;

-- AlterTable
ALTER TABLE "cart_subscriptions" ADD COLUMN "overrunPercent" INTEGER;
