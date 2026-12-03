jest.mock('../src/lib/prisma', () => ({
  products: { findMany: jest.fn() },
  promo: { findUnique: jest.fn() },
}));
jest.mock('../src/services/runchise.service', () => ({
  createPromo: jest.fn(), updatePromo: jest.fn(),
}));
const prisma = require('../src/lib/prisma');
const remote = require('../src/services/runchise.service');
const { createPromoService, updatePromoService } = require('../src/services/promo.service');
const id = '11111111-1111-4111-8111-111111111111';
const stop = new Error('stop after observing remote write');
const rewards = (ids = [101, 102]) => ({
  template: 'get_product', get_product_allow_multiple: false,
  get_product_ids: ids,
  reward_products: ids.map(product_id => ({ product_id, quantity: '1' })),
  reward_product_condition: 'condition_and',
});
const payload = () => ({
  channel: 'pos', name: 'Birthday', goal: 'increase_average_sale',
  start_date: '02/12/2026', end_date: null, owner_location_id: 1,
  promo_type: 'birthday_promo', promo_schedules: null,
  promo_rule_attributes: { use_promotion_code: false },
  promo_reward_attributes: rewards(),
});
beforeEach(() => {
  jest.clearAllMocks();
  prisma.products.findMany.mockResolvedValue([
    { runchise_id: 101, product_id: 'local-1' },
    { runchise_id: 102, product_id: 'local-2' },
  ]);
  prisma.promo.findUnique.mockResolvedValue({ promo_id: id, runchise_id: 42, promo_type: 'birthday_promo' });
  remote.createPromo.mockRejectedValue(stop);
  remote.updatePromo.mockRejectedValue(stop);
});
test('create forwards both birthday rewards and enables multiple products despite client false', async () => {
  const input = payload();
  await expect(createPromoService(input)).rejects.toBe(stop);
  expect(remote.createPromo.mock.calls[0][0].promo_reward_attributes).toEqual({ ...rewards(), get_product_allow_multiple: true, get_product_category_ids: [] });
  expect(input.promo_reward_attributes.get_product_allow_multiple).toBe(false);
});
test.each(['birthday_promo', 'loyalty_promo'])('update uses effective birthday type (previously %s)', async previousType => {
  prisma.promo.findUnique.mockResolvedValue({ promo_id: id, runchise_id: 42, promo_type: previousType });
  await expect(updatePromoService(id, {
    ...(previousType === 'loyalty_promo' ? { promo_type: 'birthday_promo' } : {}),
    promo_reward_attributes: rewards(),
  })).rejects.toBe(stop);
  expect(remote.updatePromo).toHaveBeenCalledWith(42, {
    promo_reward_attributes: { ...rewards(), get_product_allow_multiple: true },
  });
});
test('loyalty still rejects multiple products before remote create', async () => {
  await expect(createPromoService({ ...payload(), promo_type: 'loyalty_promo' })).rejects.toMatchObject({ code: 'TOO_MANY_PRODUCTS' });
  expect(remote.createPromo).not.toHaveBeenCalled();
});
test('changing birthday to loyalty rejects multiple products', async () => {
  await expect(updatePromoService(id, { promo_type: 'loyalty_promo', promo_reward_attributes: rewards() })).rejects.toMatchObject({ code: 'TOO_MANY_PRODUCTS' });
  expect(remote.updatePromo).not.toHaveBeenCalled();
});
test('single birthday reward keeps the supplied flag', async () => {
  await expect(updatePromoService(id, { promo_reward_attributes: rewards([101]) })).rejects.toBe(stop);
  expect(remote.updatePromo.mock.calls[0][1].promo_reward_attributes.get_product_allow_multiple).toBe(false);
});
test('unrelated partial update does not inject reward settings', async () => {
  await expect(updatePromoService(id, { name: 'New name' })).rejects.toBe(stop);
  expect(remote.updatePromo).toHaveBeenCalledWith(42, { name: 'New name' });
});
test('reward_products alone enables multiple rewards', async () => {
  const { get_product_ids, ...reward } = rewards();
  await expect(updatePromoService(id, { promo_reward_attributes: reward })).rejects.toBe(stop);
  expect(remote.updatePromo.mock.calls[0][1].promo_reward_attributes).toEqual({ ...reward, get_product_allow_multiple: true });
});
