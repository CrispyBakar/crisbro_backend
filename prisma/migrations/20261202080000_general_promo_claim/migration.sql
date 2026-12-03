ALTER TYPE "RedeemedType" ADD VALUE 'general';
ALTER TABLE "Promo" ADD COLUMN "claim_point_cost" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Promo" ADD CONSTRAINT "Promo_claim_point_cost_nonnegative" CHECK ("claim_point_cost" >= 0);
ALTER TABLE "Promo" ADD CONSTRAINT "Promo_user_max_claim_positive" CHECK ("user_max_claim" IS NULL OR "user_max_claim" > 0);
