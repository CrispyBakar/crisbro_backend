const express = require("express");
const { createHash, createHmac } = require("node:crypto");
const { z } = require("zod");
const { safeEqual } = require("../utils/safeEqual");
const { parseSaleTransactionId } = require("../lib/saleTransactionId");

const router = express.Router();
const saleId = z.union([z.number(), z.string()]).transform((value, ctx) => {
  const id = parseSaleTransactionId(value);
  if (id !== null) return id.toString();
  ctx.addIssue({ code: z.ZodIssueCode.custom });
  return z.NEVER;
});
const numeric = z.union([z.number(), z.string()]).nullish();
const optionalText = z.string().nullish();
const products = z.array(z.object({ product_id: numeric })).nullish();
const createdData = z.object({
  id: saleId,
  customer_phone_number: z.string().max(64).nullish(),
  applied_promos: z.array(z.object({ id: z.number().int().positive().max(2147483647) })).nullish(),
});
const eventSchema = z.object({
  type: z.literal("sale_transaction"),
  event: z.enum(["created", "void", "refund_4", "refund_void_2"]),
  time: z.string().optional(),
  data: createdData,
});
const changedEventSchema = eventSchema.extend({
  data: createdData.extend({
    brand_id: numeric,
    sales_no: numeric,
    customer_id: numeric,
    location_id: numeric,
    gross_sales: numeric,
    net_sales: numeric,
    subtotal: numeric,
    net_sales_after_tax: numeric,
    location_name: optionalText,
    order_type_name: optionalText,
    sales_time: optionalText,
    note: optionalText,
    sale_detail_transactions: products,
    status: optionalText,
    void_date: optionalText,
    void_reason: optionalText,
    total_refund: numeric,
    total_gross_refund: numeric,
    sales_returns: z.array(z.unknown()).nullish(),
  }),
});

function digest(value) {
  return createHash("sha256").update(value).digest();
}

router.post("/sale-transactions", async (req, res) => {
  const signature = req.get("x-signature") ?? "";
  if (!/^[0-9a-f]{64}$/.test(signature) || !Buffer.isBuffer(req.rawBody) || req.body === undefined) {
    console.warn(
      "[sale-webhook] Request diabaikan: format signature atau body tidak valid",
    );
    return res.status(200).end();
  }

  const webhookSecret = process.env.SALE_TRANSACTION_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return res.status(503).json({ message: "Webhook belum dikonfigurasi" });
  }
  const expectedSignature = createHmac("sha256", webhookSecret)
    .update(req.rawBody)
    .digest("hex");

  if (!safeEqual(signature, expectedSignature)) {
    console.warn("[sale-webhook] Request diabaikan: signature tidak cocok");
    return res.status(200).end();
  }

  const schema =
    req.body?.event === "created" ? eventSchema : changedEventSchema;
  const event = schema.safeParse(req.body);
  if (!event.success) {
    const issues = event.error.issues.map((issue) => ({
      field: issue.path.join(".") || "body",
      code: issue.code,
      ...("expected" in issue ? { expected: issue.expected } : {}),
    }));
    console.warn("[sale-webhook] Payload tidak valid", { issues });
    return res.status(422).json({
      message: "Payload sale transaction tidak valid",
      issues,
    });
  }

  const transaction = event.data.data;
  const eventName = event.data.event;
  const jobName = `sale-transaction-${eventName}`;
  const jobId = `${jobName}-${transaction.id}`;
  const created = eventName === "created";
  const jobData = created
    ? transaction
    : { transaction, time: event.data.time };
  try {
    const { getSaleWebhookQueue } = require("../lib/saleWebhookQueue");
    const queue = await getSaleWebhookQueue();
    const job = await queue.add(jobName, jobData, {
      jobId: created
        ? jobId
        : `${jobId}-${digest(JSON.stringify(event.data)).toString("hex")}`,
      attempts: 5,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: { age: 86400, count: 10000 },
      removeOnFail: { age: 7 * 86400, count: 10000 },
    });
    console.info("[sale-webhook] Event diterima oleh antrean", {
      event: eventName,
      transactionId: transaction.id,
      jobId: job.id,
    });
    return res.status(200).end();
  } catch (error) {
    console.error("[sale-webhook] Gagal memasukkan event ke antrean", {
      event: eventName,
      transactionId: transaction.id,
      error: error.message,
    });
    return res.status(503).json({ message: "Antrean webhook tidak tersedia" });
  }
});

module.exports = router;
