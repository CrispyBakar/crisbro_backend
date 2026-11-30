require("dotenv").config({ quiet: true });

const { Worker } = require("bullmq");
const {
  removeLegacyCustomerSyncScheduler,
  registeredCustomerSyncPointHistory,
} = require("./scheduler");
const { connection } = require("../../lib/redis");
const prisma = require("../../lib/prisma");
const {
  findCustomerByPhone,
  getPromo,
  getListPromoCodes,
} = require("../../services/runchise.service");
const {
  updateCustomerPointHistory,
} = require("../../services/customer.service");
const { customerProcessHandler } = require("./customerProcess");
const { runWebhookStep, describeWebhookError } = require("./webhookError");
const {
  upsertSaleTransactionFromWebhook,
} = require("../../services/saleTransaction.service");
const { withRunchiseRetry } = require("../../lib/runchiseRetry");
const { parseDate } = require("../../utils/datetime");

const worker = new Worker(
  "customer-sync",
  async (job) => {
    const changeJobs = [
      "sale-transaction-void",
      "sale-transaction-refund_4",
      "sale-transaction-refund_void_2",
    ];
    if (changeJobs.includes(job.name)) {
      const { transaction, time } = job.data;
      await runWebhookStep("Simpan perubahan sale transaction", () =>
        upsertSaleTransactionFromWebhook(
          transaction,
          parseDate(time) ?? new Date(job.timestamp),
        ),
      );
      return { transactionId: transaction.id };
    }
    if (job.name !== "sale-transaction-created") return { skipped: true };

    const transaction = job.data;
    const updated = await customerProcessHandler(transaction);

    const promoIds = (transaction.applied_promos ?? []).map(({ id }) => id);
    const promos = await prisma.promo.findMany({
      where: { runchise_id: { in: promoIds } },
    });

    for (const promo of promos) {
      const data = await runWebhookStep(
        `Ambil promo Runchise ${promo.runchise_id}`,
        () => withRunchiseRetry(() => getPromo(promo.runchise_id)),
      );
      await prisma.promo.update({
        where: { promo_id: promo.promo_id },
        data: { status: data.status },
      });

      const promoCodes = await runWebhookStep(
        `Ambil kode promo Runchise ${promo.runchise_id}`,
        () => withRunchiseRetry(() => getListPromoCodes(promo.runchise_id)),
      );
      for (const promoCode of promoCodes) {
        await prisma.promoCode.updateMany({
          where: { runchise_id: promoCode.id },
          data: {
            status: promoCode.status,
            number_of_usage:
              promoCode.number_of_usage == null
                ? undefined
                : Number(promoCode.number_of_usage),
            last_usage: promoCode.last_usage
              ? parseDate(promoCode.last_usage)
              : null,
            deactivate_at: promoCode.deactivate_at
              ? parseDate(promoCode.deactivate_at)
              : null,
            deactivate_reason: promoCode.deactivate_reason,
          },
        });
      }
    }

    return { updated };
  },
  {
    connection,
    concurrency: 1,
  },
);

const workerDaily = new Worker(
  "customer-point-daily",
  async (job) => {
    // Get all customers registered & sudah tersinkron ke runchise
    const customers = await prisma.customer.findMany({
      where: {
        status: "active",
        runchise_id: { not: null },
        phone_number: { not: null },
      },
      select: {
        customer_id: true,
        phone_number: true,
      },
      orderBy: {
        created_at: "desc",
      },
    });

    let updated = 0;
    let failed = 0;

    for (const customer of customers) {
      // Kegagalan satu customer (mis. Runchise 503 setelah retry habis)
      // tidak menghentikan proses customer lainnya
      try {
        const runchiseCustomer = await withRunchiseRetry(() =>
          findCustomerByPhone({ phone: customer.phone_number }),
        );
        if (!runchiseCustomer) continue;

        // Updated customer data point
        await prisma.customer.update({
          where: { customer_id: customer.customer_id },
          data: {
            name: runchiseCustomer.name,
            phone_number: runchiseCustomer.phone_number,
            address: runchiseCustomer.address,
            balance: runchiseCustomer.balance,
            province: runchiseCustomer.province,
            city: runchiseCustomer.city,
            country: runchiseCustomer.country,
            postal_code: runchiseCustomer.postal_code,
            gender: runchiseCustomer.gender,
            runchise_id: runchiseCustomer.id,
            available_point: runchiseCustomer.available_point,
            total_point: runchiseCustomer.total_point,
            runchise_synced_at: new Date(),
          },
        });

        // Update customer points history
        await updateCustomerPointHistory(customer.customer_id);

        updated++;
        console.info(
          "[customer-point-daily] Updated customer & history point: ",
          customer.phone_number,
        );
      } catch (error) {
        failed++;
        console.error(
          `Gagal sync point customer ${customer.customer_id} (phone: ${customer.phone_number}):`,
          error.message,
        );
      }
    }

    return { total: customers.length, updated, failed };
  },
  {
    connection,
    concurrency: 1,
  },
);

workerDaily.on("error", (error) => {
  console.error("Customer sync history point error: ", error);
});

workerDaily.on("failed", (job, error) => {
  console.error(`Customer point daily job ${job?.id} gagal: ${error}`);
});

workerDaily.on("completed", (job, result) => {
  console.info(
    `Customer sync point history completed: ${JSON.stringify(result)}`,
  );
});

registeredCustomerSyncPointHistory()
  .then(() => {
    console.log("Customer sync point aktif setiap 1 hari sekali.");
  })
  .catch((error) => {
    console.error("Gagal sync point scheduler: ", error);
    process.exit(1);
  });

worker.on("error", (error) => {
  console.error("Customer sync worker error:", error);
});

worker.on("completed", (job, result) => {
  if (result?.skipped) return;
  console.info("[sale-webhook] Worker selesai memproses event", {
    job: job.name,
    jobId: job.id,
    transactionId: result?.transactionId ?? job.data.id,
    customersUpdated: result?.updated,
  });
});

worker.on("failed", (job, error) => {
  console.error("[sale-webhook] Worker gagal memproses event", {
    job: job?.name,
    jobId: job?.id,
    transactionId: job?.data?.transaction?.id ?? job?.data?.id,
    attemptsMade: job?.attemptsMade,
    ...describeWebhookError(error),
  });
});

removeLegacyCustomerSyncScheduler()
  .then(() => {
    console.log("Worker webhook sale transaction aktif.");
  })
  .catch((error) => {
    console.error("Gagal menghapus scheduler polling customer sync:", error);
    process.exit(1);
  });
