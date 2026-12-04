const safeLogger = require("../../lib/safeLogger");
require("dotenv").config({ quiet: true });

const { Worker } = require("bullmq");
const { registerProductSyncScheduler } = require("./scheduler");
const { connection } = require("../../lib/redis");
const { withRunchiseRetry } = require("../../lib/runchiseRetry");
const { generateAllProducts } = require("../../services/product.service");

const worker = new Worker(
  "product-sync",
  async (job) => {
    // Ambil semua produk dari runchise lalu upsert ke tabel Products.
    // Upsert idempoten, jadi retry dari halaman pertama aman.
    const products = await withRunchiseRetry(() => generateAllProducts());

    return { synced: products.length };
  },
  {
    connection,
    concurrency: 1,
  },
);

worker.on("error", (error) => {
  safeLogger.error("jobs.product-sync.worker:25", error);
});

worker.on("failed", (job, error) => {
  safeLogger.error("jobs.product-sync.worker:29", error);
});

worker.on("completed", (job, result) => {
  safeLogger.info("jobs.product-sync.worker:33");
});

registerProductSyncScheduler()
  .then(() => {
    safeLogger.log("jobs.product-sync.worker:38");
  })
  .catch((error) => {
    safeLogger.error("jobs.product-sync.worker:41", error);
    process.exit(1);
  });
