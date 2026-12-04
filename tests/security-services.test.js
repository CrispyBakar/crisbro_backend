jest.mock('../src/lib/prisma', () => ({
  $transaction: jest.fn(), customer: {findUnique: jest.fn()},
  userBirthdayTreat: {findFirst: jest.fn(), update: jest.fn()},
  promoCode: {findUnique: jest.fn()}, products: {findMany: jest.fn()},
  banner: {findUnique: jest.fn(), update: jest.fn()},
  session: {findUnique: jest.fn(), delete: jest.fn(), updateMany: jest.fn()},
}));
jest.mock('../src/lib/redis', () => ({connection: {}}));
jest.mock('../src/services/push.service', () => ({}));
jest.mock('../src/services/runchise.service', () => ({}));
const db = require('../src/lib/prisma');
const {getBirthdayPromoInformation} = require('../src/services/birthday.service');
const {editBannerService} = require('../src/services/banner.service');
const {findActiveSession} = require('../src/services/session.service');
beforeEach(() => jest.resetAllMocks());
test('cross-customer lookup is rejected before voucher lookup', async () => {
  db.customer.findUnique.mockResolvedValue({customer_id: 'a'});
  db.userBirthdayTreat.findFirst.mockResolvedValue(null);
  await expect(getBirthdayPromoInformation('b-voucher', 'session-a')).rejects.toMatchObject({status:404, code:'PROMO_NOT_FOUND'});
  expect(db.userBirthdayTreat.findFirst).toHaveBeenCalledWith({where: {customer_id:'a',promo_code_id:'b-voucher',status:{in:['pending','claimed']}}});
  expect(db.promoCode.findUnique).not.toHaveBeenCalled();
});
test('owner receives birthday terms without internal Runchise identifiers', async () => {
  db.customer.findUnique.mockResolvedValue({customer_id:'a'});
  db.userBirthdayTreat.findFirst.mockResolvedValue({user_birthday_id:'t'});
  db.promoCode.findUnique.mockResolvedValue({promo_code_id:'p',promo:{product_ids:[],terms_conditions:'terms'}});
  db.products.findMany.mockResolvedValue([]);
  await expect(getBirthdayPromoInformation('p','session-a')).resolves.toMatchObject({promo:{terms_conditions:'terms'}});
  expect(db.promoCode.findUnique.mock.calls[0][0].where.promo.promo_type).toBe('birthday_promo');
  expect(JSON.stringify(db.promoCode.findUnique.mock.calls[0][0].select)).not.toContain('runchise_id');
});
test('changing only redirect type validates the stored URL inside the transaction', async () => {
  db.$transaction.mockImplementation(fn=>fn({...db,$executeRaw:jest.fn()}));
  db.banner.findUnique.mockResolvedValue({redirect_type:'external',url:'https://example.com'});
  await expect(editBannerService('banner',{redirect_type:'internal'})).rejects.toMatchObject({code:'INVALID_REDIRECT_URL'});
  expect(db.banner.update).not.toHaveBeenCalled();
});
test('inactive sessions are rejected and deleted; unverified active onboarding remains valid', async () => {
  const session={session_id:'s',user_id:'u',expires_at:new Date(Date.now()+60000),user:{status:'inactive'}};
  db.session.findUnique.mockResolvedValue(session);
  db.session.delete.mockResolvedValue({});
  expect(await findActiveSession('token','u')).toBe(null);
  expect(db.session.delete).toHaveBeenCalled();
  session.user={status:'active',phone_verified:false};
  expect(await findActiveSession('token','u')).toBe(session);
});
test('server responses never include raw third-party errors or credentials', () => {
  const {badRequest} = require('../src/utils/responseReuest');
  const res={status:jest.fn().mockReturnThis(),json:jest.fn()};
  const spy=jest.spyOn(console,'error').mockImplementation(()=>{});
  badRequest({res,code:502,error:'password=secret; Authorization: bearer token'});
  expect(res.status).toHaveBeenCalledWith(502);
  expect(JSON.stringify(res.json.mock.calls)).not.toContain('secret');
  expect(res.json.mock.calls[0][0].error_id).toBeTruthy();
  expect(spy.mock.calls[0][0]).toContain(res.json.mock.calls[0][0].error_id);
  spy.mockRestore();
});
