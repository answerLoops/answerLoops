-- Notes a reviewer adds to a review-queue item: raw material for the answer
-- (a product detail, a policy snippet). Kept on the item and used to draft an
-- answer on request. Never searched or served; only the approved article is.
--
-- Cleared on the same schedule as the question and answer
-- (purgeExpiredReviewText). The statement can be applied twice.
ALTER TABLE kb_review_items ADD COLUMN IF NOT EXISTS context TEXT;
