BEGIN;
ALTER TABLE "SaleTransaction" ALTER COLUMN "runchise_id" TYPE BIGINT;
ALTER TABLE "CustomerPointHistory" ALTER COLUMN "sale_transaction_id" TYPE BIGINT;
COMMIT;
