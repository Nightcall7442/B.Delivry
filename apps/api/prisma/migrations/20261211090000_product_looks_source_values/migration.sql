-- The source of a look's answer is checked for its values only. Tying it to the photo as well broke
-- a rolling deploy: an instance still on the previous release answers with a photo and no source,
-- and every such answer failed until the last instance was replaced. A NULL source reads as the
-- desk's (the column's meaning before it existed).
ALTER TABLE "product_looks" DROP CONSTRAINT "product_looks_source_check";
ALTER TABLE "product_looks" ADD CONSTRAINT "product_looks_source_check" CHECK ("source" IS NULL OR "source" IN ('desk', 'scale', 'courier'));
