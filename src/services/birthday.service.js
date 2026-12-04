const safeLogger = require("../lib/safeLogger");
const { Prisma } = require("@prisma/client");
const prisma = require("../lib/prisma");
const { connection } = require("../lib/redis");
const { getWibDateParts, formatWibDate } = require("../lib/wibDate");
const {
  findUserSubscriptions,
  sendToSubscriptions,
} = require("./push.service");
const { deactivatePromoCode } = require("./runchise.service");

const SEND_CONCURRENCY = 10;
// Penanda "sudah dikirim" cukup hidup beberapa hari; tujuannya hanya mencegah
// ucapan ganda bila job di-retry atau dijalankan ulang manual di hari yang sama.
const SENT_MARKER_TTL_SECOND = 3 * 24 * 60 * 60;

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// Customer yang lahir 29 Februari diberi ucapan tanggal 28 Februari di tahun
// non-kabisat, supaya tidak terlewat tiga tahun sekali.
function getBirthdayDays({ year, month, day }) {
  if (month === 2 && day === 28 && !isLeapYear(year)) return [28, 29];
  return [day];
}

// Hanya customer yang punya akun app dan pernah mengizinkan notifikasi;
// sisanya tidak bisa dikirimi push sama sekali.
async function findBirthdayCustomers(now) {
  const parts = getWibDateParts(now);
  const days = getBirthdayDays(parts);

  const result = await prisma.$queryRaw`
    SELECT c.customer_id, c.user_id, c.name
    FROM "Customer" c
    INNER JOIN "User" u ON u.user_id = c.user_id
    WHERE c.dob IS NOT NULL
      AND c.created_at <= NOW() - INTERVAL '2 months'
      AND EXTRACT(MONTH FROM c.dob)::int = ${parts.month}
      AND EXTRACT(DAY FROM c.dob)::int IN (${Prisma.join(days)})
      AND EXISTS (
        SELECT 1 FROM "PushSubscription" p WHERE p.user_id = c.user_id
      )
  `;

  return result;
}

function buildBirthdayMessage(name) {
  const firstName = String(name || "")
    .trim()
    .split(/\s+/)[0];

  return {
    title: firstName
      ? `Selamat ulang tahun, ${firstName}! 🎂`
      : "Selamat ulang tahun! 🎂",
    body: "Semoga harimu menyenangkan dan penuh kebahagiaian! 🎉 Kamu mendapat voucher spesial ulang tahun, langsung claim ya di aplikasi Crisbro! 🎁",
    // Sengaja tanpa `tag`: Chrome di macOS mengganti notifikasi lama ber-tag
    // sama tanpa menampilkan banner. Duplikat sudah dicegah penanda Redis.
    url: "/",
  };
}

// Klaim atomik per device per hari, bukan per user: device yang baru subscribe
// setelah run pertama tetap kebagian ucapan saat job dijalankan ulang, sementara
// device yang sudah menerima tidak dikirimi dua kali.
async function greetDevice(subscription, message, dateLabel) {
  const markerKey = `customer-birthday:${dateLabel}:${subscription.push_subscription_id}`;
  const claimed = await connection.set(
    markerKey,
    "1",
    "EX",
    SENT_MARKER_TTL_SECOND,
    "NX",
  );
  if (!claimed) return "skipped";

  let result = null;
  try {
    // Throw hanya bila VAPID belum diisi; kegagalan per device sudah di-log push.service
    const summary = await sendToSubscriptions([subscription], message);
    if (summary.sent > 0) return "sent";
    result = summary.expired > 0 ? "expired" : "failed";
  } catch (error) {
    safeLogger.error("services.birthday.service:86", error);
    result = "failed";
  }

  // Lepas klaim supaya run berikutnya di hari yang sama masih bisa mencoba lagi.
  // Subscription expired sudah dihapus, jadi tidak akan dicoba ulang.
  await connection.del(markerKey).catch(() => undefined);
  return result;
}

async function greetCustomer(customer, dateLabel) {
  const subscriptions = await findUserSubscriptions(customer.user_id);
  const message = buildBirthdayMessage(customer.name);

  return Promise.all(
    subscriptions.map((subscription) =>
      greetDevice(subscription, message, dateLabel),
    ),
  );
}

// Dijalankan worker harian: kirim ucapan ke customer yang berulang tahun hari ini (WIB).
// `customers` dihitung per customer; sent/skipped/expired/failed per device.
async function sendBirthdayGreetings({ now = new Date() } = {}) {
  const dateLabel = formatWibDate(now);
  const customers = await findBirthdayCustomers(now);
  const summary = {
    date: dateLabel,
    customers: customers.length,
    sent: 0,
    skipped: 0,
    expired: 0,
    failed: 0,
  };

  for (let i = 0; i < customers.length; i += SEND_CONCURRENCY) {
    const batch = customers.slice(i, i + SEND_CONCURRENCY);
    const results = await Promise.all(
      batch.map((customer) => greetCustomer(customer, dateLabel)),
    );
    for (const result of results.flat()) summary[result] += 1;
  }

  return summary;
}

// Simpan data dan berikan voucher untuk customer yang berulang tahun.
// Function ini mencari promo_code dengan promo_type 'birthday_promo',
// lalu membuat record di tabel UserBirthdayTreat.
async function handleBirthdayCustomer(
  customer,
  parts = getWibDateParts(new Date()),
) {
  const treatKey = {
    customer_id: customer.customer_id,
    treat_year: parts.year,
  };
  const findExistingTreat = () =>
    prisma.userBirthdayTreat.findUnique({
      where: { customer_id_treat_year: treatKey },
      select: { user_birthday_id: true },
    });
  const alreadyHasTreat = (treat) => ({
    customer_id: customer.customer_id,
    status: "ALREADY_HAS_TREAT",
    existing_treat_id: treat.user_birthday_id,
  });

  const existingTreat = await findExistingTreat();
  if (existingTreat) return alreadyHasTreat(existingTreat);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await prisma.$transaction(async (tx) => {
        const code = await tx.promoCode.findFirst({
          where: { promo: { promo_type: "birthday_promo", status: "active" }, is_claimed: false, status: "active" },
          orderBy: { created_at: "asc" },
        });
        if (!code) return null;
        const reserved = await tx.promoCode.updateMany({
          where: { promo_code_id: code.promo_code_id, is_claimed: false, status: "active", promo: { status: "active", promo_type: "birthday_promo" } },
          data: { is_claimed: true },
        });
        if (!reserved.count) throw Object.assign(new Error("Reservation conflict"), { code: "RESERVATION_CONFLICT" });
        return tx.userBirthdayTreat.create({ data: {
          ...treatKey, birthday_date: new Date(Date.UTC(parts.year, parts.month - 1, parts.day)),
          promo_code_id: code.promo_code_id, status: "pending",
        } });
      });
      if (!result) return { success: false, error: "NO_AVAILABLE_BIRTHDAY_PROMO", customer_id: customer.customer_id };
      return { success: true, user_birthday_id: result.user_birthday_id, customer_id: customer.customer_id, promo_code_id: result.promo_code_id, status: result.status };
    } catch (error) {
      if (error.code === "P2002") {
        const existing = await findExistingTreat();
        if (existing) return alreadyHasTreat(existing);
      }
      if (!["P2002", "P2034", "RESERVATION_CONFLICT"].includes(error.code) || attempt === 2) {
        return { success: false, error: "CREATE_BIRTHDAY_TREAT_FAILED", customer_id: customer.customer_id };
      }
    }
  }
}

// Proses semua customer yang berulang tahun hari ini dan berikan birthday treat.
async function processBirthdayTreats({ now = new Date() } = {}) {
  const customers = await findBirthdayCustomers(now);
  const parts = getWibDateParts(now);
  const results = {
    date: formatWibDate(now),
    total_customers: customers.length,
    success: 0,
    failed: 0,
    skipped: 0,
    details: [],
  };

  for (const customer of customers) {
    const result = await handleBirthdayCustomer(customer, parts);
    if (result.status === "ALREADY_HAS_TREAT") {
      results.skipped++;
    } else if (result.success) {
      results.success++;
    } else {
      results.failed++;
    }
    results.details.push(result);
  }

  return results;
}

// Expiredkan birthday treats dengan 2 kategori:
//
// 1. UNCLAIMED TIMEOUT (24 jam):
//    - Status: pending → expired_unclaimed
//    - Kondisi: created_at > 24 jam lalu
//    - Aksi: ROLLBACK promo_code.is_claimed = false (bisa dipakai customer lain)
//
// 2. REDEEM TIMEOUT (7 hari):
//    - Status: claimed → expired_redeem_timeout
//    - Kondisi: claimed_at > 7 hari lalu
//    - Aksi: Tidak ada rollback (voucher sudah di tangan customer)
//
async function expireOldBirthdayTreats({ now = new Date() } = {}) {
  const results = {
    unclaimed_expired: 0,
    redeem_expired: 0,
    errors: [],
  };

  // ─────────────────────────────────────────────────────────────
  // SKENARIO 1: Pending tapi tidak di-claim dalam 24 jam
  // ─────────────────────────────────────────────────────────────
  const claimDeadline = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  try {
    const unclaimedTreats = await prisma.userBirthdayTreat.findMany({
      where: {
        status: "pending",
        created_at: { lt: claimDeadline },
      },
      select: {
        user_birthday_id: true,
        promo_code_id: true,
        customer_id: true,
      },
    });

    // Proses satu per satu dengan transaction untuk atomicity + rollback promo_code
    for (const treat of unclaimedTreats) {
      try {
        const expired = await prisma.$transaction(async (tx) => {
          const changed = await tx.userBirthdayTreat.updateMany({
            where: { user_birthday_id: treat.user_birthday_id, status: "pending", created_at: { lt: claimDeadline } },
            data: { status: "expired_unclaimed", expired_at: now },
          });
          if (!changed.count) return false;
          await tx.promoCode.update({ where: { promo_code_id: treat.promo_code_id }, data: { is_claimed: false } });
          return true;
        });
        if (!expired) continue;

        results.unclaimed_expired++;
        safeLogger.log("services.birthday.service:272");
      } catch (err) {
        results.errors.push({
          type: "unclaimed",
          user_birthday_id: treat.user_birthday_id,
          error: err.message,
        });
        safeLogger.error("services.birthday.service:281", err);
      }
    }
  } catch (error) {
    safeLogger.error("services.birthday.service:288", error);
    results.errors.push({ type: "unclaimed_fetch", error: error.message });
  }

  // ─────────────────────────────────────────────────────────────
  // SKENARIO 2: Sudah claimed tapi tidak ditukarkan dalam 7 hari
  // ─────────────────────────────────────────────────────────────
  const redeemDeadline = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  try {
    // 1. Ambi dulu treats yang akan di-expire (untuk mendapatkan promo_code_id).
    const toExpire = await prisma.userBirthdayTreat.findMany({
      where: {
        status: "claimed",
        claimed_at: { lt: redeemDeadline },
        expired_at: null,
      },
      select: {
        user_birthday_id: true,
        customer_id: true,
        promo_code_id: true,
      },
    });

    // Deactivate promo_code di Runchise supaya tidak bisa dipakai lagi.
    for (const treat of toExpire) {
      if (!treat.promo_code_id) {
        safeLogger.warn("services.birthday.service:328");
        continue;
      }

      try {
        await deactivatePromoCodeById(treat.promo_code_id);
        // Record completion only after the remote deactivation succeeds. Failed
        // calls remain claimed/overdue and are retried by the next worker run.
        const changed = await prisma.userBirthdayTreat.updateMany({
          where: { user_birthday_id: treat.user_birthday_id, status: "claimed", expired_at: null },
          data: { status: "expired_redeem_timeout", expired_at: now },
        });
        results.redeem_expired += changed.count;
      } catch (err) {
        results.errors.push({
          type: "redeem_deactivate",
          user_birthday_id: treat.user_birthday_id,
          error: err.message,
        });
        safeLogger.error("services.birthday.service:342", err);
      }
    }


    if (toExpire.length > 0) {
      safeLogger.log("services.birthday.service:352");
    }
  } catch (error) {
    safeLogger.error("services.birthday.service:357", error);
    results.errors.push({ type: "redeem_expire", error: error.message });
  }

  safeLogger.log("services.birthday.service:364");

  return {
    success: results.errors.length === 0,
    ...results,
  };
}

async function deactivatePromoCodeById(promo_code_id) {
  try {
    const promoCode = await prisma.promoCode.findUnique({
      where: { promo_code_id },
      include: {
        promo: true,
      },
    });

    const promo_id = promoCode?.promo?.promo_id;

    if (!promoCode || !promo_id) {
      throw new Error("Birthday promo code missing");
    }

    await prisma.promoCode.update({
      where: { promo_code_id },
      data: {
        status: "inactive",
      },
    });

    await deactivatePromoCode(promo_id, promo_code_id);
    safeLogger.log("services.birthday.service:400");
  } catch (error) {
    safeLogger.error("services.birthday.service:404", error);
    throw error;
  }
}

// Cek apakah customer yang sedang login punya birthday treat yang masih bisa
// di-claim (popup claim voucher setelah login). Hanya treat berstatus "pending"
// yang layak ditampilkan; "claimed"/"expired_*" tidak lagi memunculkan popup.
async function getMyBirthdayTreat(user_id) {
  if (!user_id) throw new Error("user_id is required");

  const customer = await prisma.customer.findUnique({
    where: { user_id },
    select: { customer_id: true },
  });

  if (!customer) {
    return { has_claimable_treat: false, treat: null };
  }

  const treat = await prisma.userBirthdayTreat.findFirst({
    where: {
      customer_id: customer.customer_id,
      status: "pending",
    },
    orderBy: { created_at: "desc" },
    select: {
      user_birthday_id: true,
      birthday_date: true,
      treat_year: true,
      status: true,
      created_at: true,
      promo_code_id: true,
    },
  });

  return { has_claimable_treat: Boolean(treat), treat };
}

async function claimCustomerBirthdayTreat(user_id) {
  if (!user_id) throw new Error("user_id is required");

  const customer = await prisma.customer.findUnique({
    where: { user_id },
    select: { customer_id: true },
  });

  if (!customer) {
    throw new Error("Customer not found");
  }

  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const claimedTreat = await tx.userBirthdayTreat.update({
      where: { customer_id_treat_year: { customer_id: customer.customer_id, treat_year: getWibDateParts(now).year },
        status: "pending", created_at: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
      data: { status: "claimed", claimed_at: now },
    });
    const reservedCode = await tx.promoCode.findUnique({ where: { promo_code_id: claimedTreat.promo_code_id, status: "active", is_claimed: true, promo: { promo_type: "birthday_promo", status: "active" } } });
    if (!reservedCode) throw Object.assign(new Error("Birthday voucher unavailable"), { status: 409, code: "BIRTHDAY_UNAVAILABLE", expose: true });
    await tx.redeemTransaction.create({ data: {
      promo_code_id: claimedTreat.promo_code_id, customer_id: customer.customer_id, redeemed_type: "birthday",
    } });
    return claimedTreat;
  });
}

async function getBirthdayPromoInformation(promo_code_id, user_id) {
  const denied = () => Object.assign(new Error("Promo not found"), { status: 404, code: "PROMO_NOT_FOUND", expose: true });
  if (!user_id) throw denied();
  const customer = await prisma.customer.findUnique({ where: { user_id }, select: { customer_id: true } });
  if (!customer || !await prisma.userBirthdayTreat.findFirst({ where: { customer_id: customer.customer_id, promo_code_id, status: { in: ["pending", "claimed"] } } })) throw denied();
  if (!promo_code_id) throw new Error("promo_code_id is required");

  const promoCode = await prisma.promoCode.findUnique({
    where: { promo_code_id, promo: { promo_type: "birthday_promo" } },
    select: {
      promo_code_id: true,
      status: true,
      promo: {
        select: {
          promo_id: true,
          name: true,
          status: true,
          channel: true,
          promo_type: true,
          location_ids: true,
          product_ids: true,
          terms_conditions: true,
        },
      },
    },
  });

  if (!promoCode) throw denied();

  const products = await prisma.products.findMany({
    where: {
      product_id: { in: promoCode.promo.product_ids },
    },
  });

  const productsImageUrl = products.flatMap((v) => v.image_url);

  const combinedPromo = {
    ...promoCode,
    imageUrl: productsImageUrl,
  };

  return combinedPromo;
}

module.exports = {
  sendBirthdayGreetings,
  getBirthdayDays,
  handleBirthdayCustomer,
  processBirthdayTreats,
  expireOldBirthdayTreats,
  getMyBirthdayTreat,
  claimCustomerBirthdayTreat,
  getBirthdayPromoInformation,
};
