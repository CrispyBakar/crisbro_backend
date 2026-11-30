ALTER TABLE "SaleTransaction"
    ALTER COLUMN "customer_id" DROP NOT NULL,
    ADD COLUMN "status" TEXT,
    ADD COLUMN "void_date" TIMESTAMP(3),
    ADD COLUMN "void_reason" TEXT,
    ADD COLUMN "total_refund" DOUBLE PRECISION,
    ADD COLUMN "total_gross_refund" DOUBLE PRECISION,
    ADD COLUMN "sales_returns" JSONB,
    ADD COLUMN "runchise_webhook_at" TIMESTAMP(3);
