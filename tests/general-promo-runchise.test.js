jest.mock('../src/lib/prisma', () => ({}));
jest.mock('axios', () => ({ create: jest.fn(() => ({ post: jest.fn(), patch: jest.fn() })), isAxiosError: () => false }));
const axios = require('axios');
const { createPromo, updatePromo } = require('../src/services/runchise.service');
const client = axios.create.mock.results[0].value;
beforeEach(() => {
  client.post.mockResolvedValue({ data: { promo: { id: 42 } } });
  client.patch.mockResolvedValue({ data: { promo: { id: 42 } } });
});
test('Runchise POST and PATCH never receive local claim configuration', async () => {
  const local = { promo_type: 'general_promo', terms_conditions: 'Terms', user_max_claim: 3, is_free_claim: false, claim_point_cost: 25 };
  await createPromo({ ...local, channel: 'pos', name: 'General', goal: 'increase_average_sale',
    start_date: '02/12/2026', end_date: null, owner_location_id: 1, promo_schedules: null,
    promo_rule_attributes: { use_promotion_code: true },
    promo_reward_attributes: { template: 'discount_percentage', discount_amount: 20, discount_is_percentage: true } });
  await updatePromo(42, { ...local, name: 'Updated' });
  for (const sent of [client.post.mock.calls[0][1], client.patch.mock.calls[0][1]]) {
    for (const key of Object.keys(local)) expect(sent).not.toHaveProperty(key);
  }
  expect(client.patch).toHaveBeenCalledWith('/promos/42', { name: 'Updated' });
});
