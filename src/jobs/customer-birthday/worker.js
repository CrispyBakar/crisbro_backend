const safeLogger = require("../../lib/safeLogger");
require("dotenv").config({ quiet: true });

const { Worker } = require("bullmq");
const {
  registerCustomerBirthdayScheduler,
  CUSTOMER_BIRTHDAY_PATTERN,
  CUSTOMER_BIRTHDAY_TZ,
} = require("./scheduler");
const { connection } = require("../../lib/redis");
const {
  sendBirthdayGreetings,
  processBirthdayTreats,
  expireOldBirthdayTreats,
} = require("../../services/birthday.service");

const worker = new Worker(
  "customer-birthday",
  // Aman di-retry: tiap device hanya diberi ucapan sekali per hari
  // (penanda di Redis), jadi job bisa dijalankan ulang tanpa spam.
  async () => {
    // 1. Expiredkan birthday treats yang sudah lewat masa berlakunya
    safeLogger.log("jobs.customer-birthday.worker:22");
    const expiredResult = await expireOldBirthdayTreats();
    safeLogger.info("birthday.expiration.completed", { count: expiredResult.unclaimed_expired + expiredResult.redeem_expired, failed: expiredResult.errors.length });

    // 2. Proses pemberian birthday treat (voucher) ke customer yang berulang tahun
    //    Dilakukan SEBELUM mengirim greeting, supaya voucher sudah tersedia
    //    saat customer menerima notifikasi
    safeLogger.log("jobs.customer-birthday.worker:29");
    const treatResult = await processBirthdayTreats();
    safeLogger.info("birthday.allocation.completed", { total: treatResult.total_customers, count: treatResult.success, failed: treatResult.failed, skipped: treatResult.skipped });

    // 3. Kirim ucapan ulang tahun + info voucher
    safeLogger.log("jobs.customer-birthday.worker:34");
    const greetingResult = await sendBirthdayGreetings();
    safeLogger.info("birthday.greetings.completed", greetingResult);

    // Return combined result
    return {
      expired: expiredResult,
      treat: treatResult,
      greeting: greetingResult,
    };
  },
  {
    connection,
    concurrency: 1,
  },
);

worker.on("error", (error) => {
  safeLogger.error("jobs.customer-birthday.worker:52", error);
});

worker.on("failed", (job, error) => {
  safeLogger.error("jobs.customer-birthday.worker:56", error);
});

worker.on("completed", (job, result) => {
  safeLogger.info("jobs.customer-birthday.worker:60");
});

registerCustomerBirthdayScheduler()
  .then(() => {
    safeLogger.log("jobs.customer-birthday.worker:65");
  })
  .catch((error) => {
    safeLogger.error("jobs.customer-birthday.worker:70", error);
    process.exit(1);
  });
