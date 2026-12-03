jest.mock('../src/lib/prisma', () => ({ $transaction: jest.fn() }));
jest.mock('../src/services/runchise.service', () => ({ adjustCustomerPoint: jest.fn(), getListCustomerPointHistory: jest.fn() }));
jest.mock('../src/lib/runchiseRetry', () => ({ withRunchiseRetry: fn => fn(), isRunchiseErrorResponse: () => false, isAmbiguousRunchiseError: () => false }));
const prisma = require('../src/lib/prisma');
const remote = require('../src/services/runchise.service');
const { claimGeneralPromo } = require('../src/services/redeemTransaction.service');
let tx;
const promo = () => ({ promo_id: 'promo', promo_type: 'general_promo', status: 'active',
  user_max_claim: 2, is_free_claim: true, claim_point_cost: 10, promoRule: { use_promotion_code: true } });
beforeEach(() => {
  jest.clearAllMocks();
  tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    customer: { findFirst: jest.fn().mockResolvedValue({ customer_id: 'customer', runchise_id: 1, available_point: 100 }), updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ available_point: 90 }) },
    promo: { findUnique: jest.fn().mockResolvedValue(promo()) },
    promoCode: { findMany: jest.fn().mockResolvedValue([{ promo_code_id: 'code', code: 'ABC' }]), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    redeemTransaction: { count: jest.fn().mockResolvedValue(0), create: jest.fn().mockResolvedValue({ redeem_transaction_id: 'redeem', redeemed_at: new Date() }) },
  };
  prisma.$transaction.mockImplementation(fn => fn(tx));
  remote.adjustCustomerPoint.mockResolvedValue({});
});
test('free claim records general identifier and customer/promo history, without point deduction', async () => {
  const result = await claimGeneralPromo('user', 'promo');
  expect(result).toMatchObject({ redeemed_type: 'general', points_spent: 0, claimed_count: 1, remaining_claims: 1 });
  expect(tx.redeemTransaction.create.mock.calls[0][0].data).toMatchObject({ customer_id: 'customer', promo_code_id: 'code', redeemed_type: 'general', points_spent: 0 });
  expect(tx.redeemTransaction.count).toHaveBeenCalledWith({ where: { customer_id: 'customer', promoCode: { promo_id: 'promo' } } });
  expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.redeemTransaction.count.mock.invocationCallOrder[0]);
  expect(tx.customer.updateMany).not.toHaveBeenCalled();
  expect(remote.adjustCustomerPoint).not.toHaveBeenCalled();
});
test('limit reached rejects before assigning another code', async () => {
  tx.redeemTransaction.count.mockResolvedValue(2);
  await expect(claimGeneralPromo('user', 'promo')).rejects.toMatchObject({ code: 'CLAIM_LIMIT_REACHED' });
  expect(tx.promoCode.updateMany).not.toHaveBeenCalled();
});
test('paid claim uses current configured price and snapshots points spent', async () => {
  tx.promo.findUnique.mockResolvedValue({ ...promo(), is_free_claim: false });
  const result = await claimGeneralPromo('user', 'promo');
  expect(result.points_spent).toBe(10);
  expect(remote.adjustCustomerPoint).toHaveBeenCalledWith(1, 10, 'subtract', expect.stringContaining('#redeem'));
});
test('insufficient points throws inside transaction for rollback', async () => {
  tx.promo.findUnique.mockResolvedValue({ ...promo(), is_free_claim: false });
  tx.customer.updateMany.mockResolvedValue({ count: 0 });
  await expect(claimGeneralPromo('user', 'promo')).rejects.toMatchObject({ code: 'INSUFFICIENT_POINTS' });
  expect(remote.adjustCustomerPoint).not.toHaveBeenCalled();
});
test.each([
  [{ promo_type: 'loyalty_promo' }, 'PROMO_NOT_FOUND'],
  [{ status: 'inactive' }, 'PROMO_INACTIVE'],
  [{ start_date: new Date('2999-01-01') }, 'PROMO_NOT_STARTED'],
  [{ end_date: new Date('2000-01-01') }, 'PROMO_EXPIRED'],
  [{ user_max_claim: null }, 'INVALID_CLAIM_CONFIGURATION'],
  [{ is_free_claim: false, claim_point_cost: 0 }, 'INVALID_CLAIM_CONFIGURATION'],
  [{ promoRule: { use_promotion_code: false } }, 'PROMO_CODES_DISABLED'],
])('rejects invalid eligibility %j', async (fields, code) => {
  tx.promo.findUnique.mockResolvedValue({ ...promo(), ...fields });
  await expect(claimGeneralPromo('user', 'promo')).rejects.toMatchObject({ code });
  expect(tx.promoCode.updateMany).not.toHaveBeenCalled();
});
test('no session cannot query another customer', async () => {
  await expect(claimGeneralPromo(undefined, 'promo')).rejects.toMatchObject({ statusCode: 401 });
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
test('code already claimed by another request cannot be issued twice', async () => {
  tx.promoCode.updateMany.mockResolvedValue({ count: 0 });
  await expect(claimGeneralPromo('user', 'promo')).rejects.toMatchObject({ code: 'VOUCHER_UNAVAILABLE' });
  expect(tx.redeemTransaction.create).not.toHaveBeenCalled();
});
test('concurrent claims wait on the customer/promo lock and re-count after the first commit', async () => {
  let count = 0;
  let tail = Promise.resolve();
  prisma.$transaction.mockImplementation(async fn => {
    let release;
    const ownTx = { ...tx, $queryRaw: jest.fn().mockImplementation(async (query, key) => {
      if (!query[0].includes('pg_advisory_xact_lock')) return [];
      expect(key).toBe('general-claim:customer:promo');
      const prior = tail;
      tail = new Promise(resolve => { release = resolve; });
      await prior;
      return [];
    }) };
    try { return await fn(ownTx); } finally { release?.(); }
  });
  tx.promo.findUnique.mockResolvedValue({ ...promo(), user_max_claim: 1 });
  tx.redeemTransaction.count.mockImplementation(async () => count);
  tx.redeemTransaction.create.mockImplementation(async () => { count++; return { redeem_transaction_id: 'one' }; });
  const results = await Promise.allSettled([claimGeneralPromo('user', 'promo'), claimGeneralPromo('user', 'promo')]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(r => r.status === 'rejected').reason.code).toBe('CLAIM_LIMIT_REACHED');
  expect(tx.redeemTransaction.create).toHaveBeenCalledTimes(1);
});
test('confirmed remote deduction failure compensates the transaction, code and points', async () => {
  tx.promo.findUnique.mockResolvedValue({ ...promo(), is_free_claim: false });
  const failure = new Error('remote rejected');
  remote.adjustCustomerPoint.mockRejectedValueOnce(failure);
  prisma.redeemTransaction = { delete: jest.fn().mockResolvedValue({}) };
  prisma.promoCode = { update: jest.fn().mockResolvedValue({}) };
  prisma.customer = { update: jest.fn().mockResolvedValue({}) };
  prisma.$transaction.mockImplementation(arg => Array.isArray(arg) ? Promise.all(arg) : arg(tx));
  await expect(claimGeneralPromo('user', 'promo')).rejects.toBe(failure);
  expect(prisma.redeemTransaction.delete).toHaveBeenCalledWith({ where: { redeem_transaction_id: 'redeem' } });
  expect(prisma.promoCode.update).toHaveBeenCalledWith({ where: { promo_code_id: 'code' }, data: { is_claimed: false } });
  expect(prisma.customer.update.mock.calls[0][0].data.available_point).toEqual({ increment: 10 });
});
