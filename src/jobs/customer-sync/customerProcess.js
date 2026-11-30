const prisma = require("../../lib/prisma");
const { normalizePhone, phoneVariants } = require("../../lib/phoneNumber");
const { withRunchiseRetry } = require("../../lib/runchiseRetry");
const { updateCustomerPointHistory } = require("../../services/customer.service");
const { findCustomerByPhone } = require("../../services/runchise.service");
const { syncSaleTransactionFromRunchise } = require("../../services/saleTransaction.service");
const { notifyUserSafely } = require("../../services/push.service");
const { runWebhookStep } = require("./webhookError");

async function customerProcessHandler(transaction) {
  const phone = transaction.customer_phone_number;
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) return 0;

  const customers = await prisma.customer.findMany({
    where: {
      OR: [
        { normalized_phone_number: normalizedPhone },
        {
          phone_number: {
            in: [...phoneVariants(normalizedPhone), `+62${normalizedPhone}`, phone],
          },
        },
      ],
    },
  });
  if (customers.length === 0) return 0;

  const data = await runWebhookStep("Cari customer di Runchise", () =>
    withRunchiseRetry(() => findCustomerByPhone({ phone })),
  );
  if (!data) return 0;

  // Pilih satu pemilik karena SaleTransaction punya satu customer_id.
  const customer =
    customers.find((candidate) => candidate.runchise_id === data.id) ??
    (customers.length === 1 ? customers[0] : null);
  if (!customer) {
    throw new Error(`Nomor customer ambigu untuk transaksi ${transaction.id}`);
  }

  await runWebhookStep("Ambil dan simpan detail sale transaction", () =>
    syncSaleTransactionFromRunchise(customer, transaction.id),
  );
  await runWebhookStep("Sinkronkan riwayat poin customer", () =>
    updateCustomerPointHistory(customer.customer_id, data.id),
  );
  await prisma.customer.update({
    where: { customer_id: customer.customer_id },
    data: {
      runchise_id: data.id,
      available_point: data.available_point,
      total_point: data.total_point,
      runchise_synced_at: new Date(),
    },
  });

  const gained = Number(data.available_point) - Number(customer.available_point);
  if (customer.user_id && customer.runchise_synced_at && gained > 0) {
    await notifyUserSafely(customer.user_id, {
      title: "Point kamu bertambah! 🎉",
      body: `${gained} poin dari transaksi terbarumu. Saldo sekarang ${data.available_point} poin.`,
      url: "/settings/point-history",
      tag: "point-earned",
    });
  }
  return 1;
}

module.exports = { customerProcessHandler };
