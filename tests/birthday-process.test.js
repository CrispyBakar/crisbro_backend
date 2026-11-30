jest.mock("../src/lib/prisma", () => ({
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
  userBirthdayTreat: { findUnique: jest.fn() },
  promoCode: { findFirst: jest.fn(), update: jest.fn() },
}));
jest.mock("../src/lib/redis", () => ({ connection: {} }));
jest.mock("../src/services/push.service", () => ({}));
jest.mock("../src/services/runchise.service", () => ({}));

const prisma = require("../src/lib/prisma");
const { processBirthdayTreats } = require("../src/services/birthday.service");

const now = new Date("2026-11-30T03:00:00Z");

beforeEach(() => {
  jest.resetAllMocks();
  prisma.$queryRaw.mockResolvedValue([{ customer_id: "customer-1" }]);
});

test.each(["expired_unclaimed", "expired_redeem_timeout"])(
  "skips an existing %s treat without allocating a promo code",
  async (status) => {
    prisma.userBirthdayTreat.findUnique.mockResolvedValue({
      user_birthday_id: "treat-1",
      status,
    });

    await expect(processBirthdayTreats({ now })).resolves.toMatchObject({
      skipped: 1,
      failed: 0,
      details: [{ status: "ALREADY_HAS_TREAT", existing_treat_id: "treat-1" }],
    });
    expect(prisma.userBirthdayTreat.findUnique).toHaveBeenCalledWith({
      where: {
        customer_id_treat_year: { customer_id: "customer-1", treat_year: 2026 },
      },
      select: { user_birthday_id: true },
    });
    expect(prisma.promoCode.findFirst).not.toHaveBeenCalled();
  },
);

test("skips a treat inserted by another job while the transaction was running", async () => {
  prisma.userBirthdayTreat.findUnique
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ user_birthday_id: "treat-1" });
  prisma.promoCode.findFirst.mockResolvedValue({ promo_code_id: "promo-1" });
  prisma.$transaction.mockRejectedValue({ code: "P2002" });

  await expect(processBirthdayTreats({ now })).resolves.toMatchObject({
    skipped: 1,
    failed: 0,
    details: [{ status: "ALREADY_HAS_TREAT", existing_treat_id: "treat-1" }],
  });
  expect(prisma.promoCode.update).not.toHaveBeenCalled();
});
