jest.mock('../src/lib/prisma', () => ({
  promo: { findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn() },
  products: { findMany: jest.fn() }, location: { findMany: jest.fn() },
  promoRule: { upsert: jest.fn() }, promoReward: { upsert: jest.fn() },
  promoCode: { findMany: jest.fn() }, loyaltyProduct: { updateMany: jest.fn() },
  $transaction: jest.fn(),
}));
jest.mock('../src/services/runchise.service', () => ({ createPromo: jest.fn(), updatePromo: jest.fn(), getPromo: jest.fn() }));
const prisma = require('../src/lib/prisma');
const remote = require('../src/services/runchise.service');
const { createPromoService, updatePromoService } = require('../src/services/promo.service');
const id = '11111111-1111-4111-8111-111111111111';
const payload = () => ({
  promo_type: 'general_promo', name: 'General discount', channel: 'pos',
  goal: 'increase_average_sale', start_date: '02/12/2026', end_date: null,
  owner_location_id: 1, promo_schedules: null, user_max_claim: 2,
  promo_rule_attributes: { use_promotion_code: false },
  promo_reward_attributes: { template: 'discount_percentage', discount_amount: 20 },
});
const existing = () => ({ promo_id: id, runchise_id: 42, promo_type: 'general_promo',
  user_max_claim: 2, is_free_claim: true, claim_point_cost: 50,
  promoReward: { template: 'discount_percentage', discount_amount: '20' } });
beforeEach(() => {
  jest.clearAllMocks();
  const response = { id: 42, status: 'active', owner_location_id: 1, locations: [],
    promo_rule: { id: 10, order_types: [], maximum_qty_applied_to_products: [], use_promotion_code: false },
    promo_reward: { id: 11, template: 'discount_percentage', get_products: [] } };
  remote.createPromo.mockResolvedValue(response);
  remote.getPromo.mockResolvedValue(response);
  prisma.promo.findUnique.mockResolvedValue(existing());
  prisma.products.findMany.mockResolvedValue([]);
  prisma.location.findMany.mockResolvedValue([{ runchise_id: 1, location_id: 'location' }]);
  prisma.$transaction.mockImplementation(fn => fn(prisma));
  prisma.promo.upsert.mockImplementation(async ({ create }) => ({ ...create, promo_id: id }));
  prisma.promo.update.mockImplementation(async ({ data }) => ({ ...existing(), ...data, promo_id: id }));
  prisma.promoRule.upsert.mockImplementation(async ({ create }) => create);
  prisma.promoReward.upsert.mockImplementation(async ({ create }) => create);
  prisma.promoCode.findMany.mockResolvedValue([]);
});
test('create stores local limits, defaults to free and sends percentage discount without products', async () => {
  const result = await createPromoService(payload());
  expect(result.promo).toMatchObject({ user_max_claim: 2, is_free_claim: true, product_ids: [] });
  expect(remote.createPromo.mock.calls[0][0].promo_reward_attributes).toMatchObject({ discount_is_percentage: true, get_product_ids: [], reward_products: [] });
});
test.each([0, -1, 1.5, '2', null, undefined])('invalid/missing user_max_claim %s rejected before remote write', async value => {
  await expect(createPromoService({ ...payload(), user_max_claim: value })).rejects.toBeDefined();
  expect(remote.createPromo).not.toHaveBeenCalled();
});
test.each([0, 101, -5])('invalid percentage %s rejected', async discount_amount => {
  const input = payload(); input.promo_reward_attributes.discount_amount = discount_amount;
  await expect(createPromoService(input)).rejects.toBeDefined();
  expect(remote.createPromo).not.toHaveBeenCalled();
});
test('selected products rejected before remote request', async () => {
  const input = payload(); input.promo_reward_attributes.get_product_ids = [101];
  await expect(createPromoService(input)).rejects.toBeDefined();
  expect(remote.createPromo).not.toHaveBeenCalled();
});
test.each([50000, '50000.50', 0, null])('optional minimum %s is forwarded and saved from remote response', async total_min => {
  const response = await remote.getPromo();
  response.promo_rule.total_min = total_min;
  await updatePromoService(id, { promo_rule_attributes: { total_min } });
  expect(remote.updatePromo).toHaveBeenCalledWith(42, { promo_rule_attributes: { total_min } });
  expect(prisma.promoRule.upsert.mock.calls[0][0].create.total_min).toBe(total_min === null ? null : String(total_min));
});
test.each([-1, '-100', 'invalid', ''])('invalid minimum %s is rejected before remote update', async total_min => {
  await expect(updatePromoService(id, { promo_rule_attributes: { total_min } })).rejects.toBeDefined();
  expect(remote.updatePromo).not.toHaveBeenCalled();
});
test('local-only update persists dynamic limit and price without PATCH to Runchise', async () => {
  await updatePromoService(id, { user_max_claim: 4, is_free_claim: false, claim_point_cost: 80 });
  expect(remote.updatePromo).not.toHaveBeenCalled();
  expect(prisma.promo.update.mock.calls[0][0].data).toMatchObject({ user_max_claim: 4, is_free_claim: false, claim_point_cost: 80 });
});
test('paid promo must have a positive configured price', async () => {
  await expect(createPromoService({ ...payload(), is_free_claim: false })).rejects.toBeDefined();
  expect(remote.createPromo).not.toHaveBeenCalled();
});
test('switching back to free retains the configured price for later reuse', async () => {
  prisma.promo.findUnique.mockResolvedValue({ ...existing(), is_free_claim: false });
  await updatePromoService(id, { is_free_claim: true });
  const data = prisma.promo.update.mock.calls[0][0].data;
  expect(data.is_free_claim).toBe(true);
  expect(data.claim_point_cost).toBeUndefined();
  expect(remote.updatePromo).not.toHaveBeenCalled();
});
test('switching to paid can reuse the stored positive price', async () => {
  await updatePromoService(id, { is_free_claim: false });
  expect(prisma.promo.update.mock.calls[0][0].data.is_free_claim).toBe(false);
});
test('price cannot be cleared while paid claiming is enabled', async () => {
  prisma.promo.findUnique.mockResolvedValue({ ...existing(), is_free_claim: false });
  await expect(updatePromoService(id, { claim_point_cost: 0 })).rejects.toBeDefined();
  expect(prisma.promo.update).not.toHaveBeenCalled();
  expect(remote.updatePromo).not.toHaveBeenCalled();
});
test('partial updates preserve omitted local settings', async () => {
  await updatePromoService(id, { name: 'Renamed' });
  const data = prisma.promo.update.mock.calls[0][0].data;
  expect(data.user_max_claim).toBeUndefined();
  expect(data.is_free_claim).toBeUndefined();
  expect(data.claim_point_cost).toBeUndefined();
  expect(remote.updatePromo).toHaveBeenCalledWith(42, { name: 'Renamed' });
});
test('dedicated general update rejects other promo types', async () => {
  prisma.promo.findUnique.mockResolvedValue({ ...existing(), promo_type: 'loyalty_promo' });
  await expect(updatePromoService(id, { name: 'test' }, 'general_promo')).rejects.toMatchObject({ statusCode: 404 });
  expect(remote.updatePromo).not.toHaveBeenCalled();
});
test('conversion clears stored product restrictions and links', async () => {
  prisma.promo.findUnique.mockResolvedValue({ ...existing(), promo_type: 'loyalty_promo' });
  await updatePromoService(id, { promo_type: 'general_promo', user_max_claim: 3 });
  expect(remote.updatePromo.mock.calls[0][1]).toMatchObject({
    promo_rule_attributes: { product_ids: [], maximum_qty_applied_to_products: [] },
    promo_reward_attributes: { template: 'discount_percentage', discount_is_percentage: true, get_product_ids: [], reward_products: [] },
  });
  expect(prisma.promo.update.mock.calls[0][0].data).toMatchObject({ product_ids: [], is_free_claim: true });
  expect(prisma.loyaltyProduct.updateMany).toHaveBeenCalledWith({ where: { promo_id: id, product_id: { notIn: [] } }, data: { promo_id: null } });
});
