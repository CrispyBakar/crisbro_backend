// Run only with npm run test:security:postgres and an explicitly isolated database.
const url = process.env.SECURITY_TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== '/crisbro_security' || !['127.0.0.1','localhost'].includes(new URL(url).hostname)) {
  throw new Error('SECURITY_TEST_DATABASE_URL must target localhost/crisbro_security; never production');
}
process.env.DATABASE_URL = url;
jest.mock('../src/lib/redis', () => ({connection:{}}));
jest.mock('../src/services/push.service', () => ({notifyStaffSafely:jest.fn()}));
jest.mock('../src/services/runchise.service', () => ({deactivatePromoCode:jest.fn()}));
jest.mock('../src/services/email.service', () => ({sendReferralValidationEmail:jest.fn()}));
jest.mock('../src/services/emailVerification.service', () => ({}));
jest.mock('../src/services/saleTransaction.service', () => ({generateSaleTransactionsFromRunchise:jest.fn()}));
const db = require('../src/lib/prisma');
const {handleBirthdayCustomer, claimCustomerBirthdayTreat, expireOldBirthdayTreats} = require('../src/services/birthday.service');
const {sendUserReferenceCode,verifyUserPhone} = require('../src/services/auth.service');
const {generateSaleTransactionsFromRunchise} = require('../src/services/saleTransaction.service');
const {findActiveSession,createSession} = require('../src/services/session.service');
const {createReference} = require('../src/lib/activationReference');
let serial=0;
async function customer() {
  const i=++serial;
  return db.customer.create({data:{name:'security-test',status:'active',user:{create:{username:`security-${i}`,email:`security-${i}@example.test`,phone:`8120000${String(i).padStart(5,'0')}`,password_hash:'not-used',role:'customer',status:'active'}}},include:{user:true}});
}
async function promo(count=1) {
  return db.promo.create({data:{runchise_id:++serial,name:'security',status:'active',owner_location_id:'test',promo_type:'birthday_promo',PromoCode:{create:Array.from({length:count},()=>({status:'active'}))}},include:{PromoCode:true}});
}
async function session(c,token='test-token') {
  return createSession({userId:c.user_id,role:'customer',token,tokenExpMs:Date.now()+3600000});
}
beforeEach(async()=>{
  // Database name/host guard above is mandatory for this destructive test cleanup.
  await db.$executeRawUnsafe('TRUNCATE "UserBirthdayTreat", "User", "Customer", "Promo", "RateLimitCounter" CASCADE');
  jest.clearAllMocks();
});
afterAll(()=>db.$disconnect());
test('real concurrent allocation, annual idempotency and partial unique index',async()=>{
  await promo(4);
  const customers=await Promise.all(Array.from({length:8},()=>customer()));
  const results=await Promise.all(customers.map(c=>handleBirthdayCustomer(c)));
  expect(results.filter(r=>r.success).length).toBeGreaterThan(0);
  const treats=await db.userBirthdayTreat.findMany();
  expect(new Set(treats.map(t=>t.promo_code_id)).size).toBe(treats.length);
  expect(await db.promoCode.count({where:{is_claimed:true}})).toBe(treats.length);
  const t=treats[0];
  await expect(db.userBirthdayTreat.create({data:{customer_id:'other',treat_year:2026,birthday_date:new Date(),promo_code_id:t.promo_code_id}})).rejects.toMatchObject({code:'P2002'});
  await expect(handleBirthdayCustomer(customers.find(c=>c.customer_id===t.customer_id))).resolves.toMatchObject({status:'ALREADY_HAS_TREAT'});
});
test('simultaneous allocations for one customer create one entitlement and one reservation',async()=>{
  await promo(3);const c=await customer();
  await Promise.all(Array.from({length:6},()=>handleBirthdayCustomer(c)));
  expect(await db.userBirthdayTreat.count()).toBe(1);
  expect(await db.promoCode.count({where:{is_claimed:true}})).toBe(1);
});
test('failed allocation rolls reservation back',async()=>{
  await promo();const c=await customer();
  await expect(handleBirthdayCustomer(c,{year:2026,month:NaN,day:1})).resolves.toMatchObject({success:false});
  expect(await db.promoCode.count({where:{is_claimed:true}})).toBe(0);
});
test('claim concurrent calls create only one redemption; failed claim preserves entitlement',async()=>{
  await promo();const c=await customer();await handleBirthdayCustomer(c);
  const results=await Promise.allSettled(Array.from({length:5},()=>claimCustomerBirthdayTreat(c.user_id)));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(await db.redeemTransaction.count()).toBe(1);
  await db.userBirthdayTreat.updateMany({data:{status:'pending'}});
  await expect(claimCustomerBirthdayTreat(c.user_id)).rejects.toMatchObject({code:'P2002'});
  expect((await db.userBirthdayTreat.findFirst()).status).toBe('pending');
  expect(await db.promoCode.count({where:{is_claimed:true}})).toBe(1);
});
test('expiration releases only unclaimed vouchers and permits legitimate reuse',async()=>{
  await promo();const c=await customer();await handleBirthdayCustomer(c);
  await db.userBirthdayTreat.updateMany({data:{created_at:new Date(Date.now()-25*3600000)}});
  await Promise.all([expireOldBirthdayTreats(),expireOldBirthdayTreats()]);
  expect(await db.promoCode.count({where:{is_claimed:false}})).toBe(1);
  const next=await customer();await expect(handleBirthdayCustomer(next)).resolves.toMatchObject({success:true});
  expect(await db.userBirthdayTreat.count()).toBe(2);
});
test('user/customer deactivation and role changes revoke sessions permanently',async()=>{
  const c=await customer();await session(c);
  await db.user.update({where:{user_id:c.user_id},data:{status:'inactive'}});
  expect(await findActiveSession('test-token',c.user_id)).toBe(null);
  await db.user.update({where:{user_id:c.user_id},data:{status:'active'}});
  expect(await db.session.count()).toBe(0);
  await session(c);
  await db.user.update({where:{user_id:c.user_id},data:{role:'marketing'}});
  expect(await db.session.count()).toBe(0);
  await db.user.update({where:{user_id:c.user_id},data:{role:'customer'}});
  await session(c);
  await db.customer.update({where:{customer_id:c.customer_id},data:{status:'inactive'}});
  expect(await db.session.count()).toBe(0);
  await expect(session(c)).rejects.toThrow();
});
test('concurrent session creation and deactivation never leave a usable session',async()=>{
  const c=await customer();
  await Promise.allSettled([session(c),db.user.update({where:{user_id:c.user_id},data:{status:'inactive'}})]);
  expect(await findActiveSession('test-token',c.user_id)).toBe(null);
  expect(await db.session.count()).toBe(0);
});
test('activation rotation, concurrent consumption and replay do not repeat side effects',async()=>{
  const c=await customer();
  const old=await sendUserReferenceCode(c.user_id);
  const fresh=await sendUserReferenceCode(c.user_id);
  const stored=await db.user.findUnique({where:{user_id:c.user_id}});
  expect(stored.no_referensi).not.toBe(fresh.user.no_referensi);
  await expect(verifyUserPhone({raw_phone:c.user.phone,noRef:old.user.no_referensi})).rejects.toMatchObject({code:'ACTIVATION_INVALID'});
  const results=await Promise.allSettled(Array.from({length:5},()=>verifyUserPhone({raw_phone:c.user.phone,noRef:fresh.user.no_referensi})));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(generateSaleTransactionsFromRunchise).toHaveBeenCalledTimes(1);
  await expect(verifyUserPhone({raw_phone:c.user.phone,noRef:fresh.user.no_referensi})).rejects.toMatchObject({code:'ACTIVATION_INVALID'});
});
test('issue and verification quotas are enforced per user/phone',async()=>{
  const c=await customer();
  for(let i=0;i<5;i++) await sendUserReferenceCode(c.user_id);
  await expect(sendUserReferenceCode(c.user_id)).rejects.toMatchObject({code:'ACTIVATION_RATE_LIMITED'});
  for(let i=0;i<10;i++) await expect(verifyUserPhone({raw_phone:c.user.phone,noRef:'invalid'})).rejects.toThrow();
  await expect(verifyUserPhone({raw_phone:c.user.phone,noRef:'invalid'})).rejects.toMatchObject({code:'ACTIVATION_RATE_LIMITED'});
});
test('expired and legacy activation references fail without side effects',async()=>{
  const c=await customer();
  const clock=jest.spyOn(Date,'now').mockReturnValue(Date.now()-3600000);
  const expired=createReference(c.user_id,c.user.phone);
  clock.mockRestore();
  await db.user.update({where:{user_id:c.user_id},data:{no_referensi:expired.hash}});
  await expect(verifyUserPhone({raw_phone:c.user.phone,noRef:expired.token})).rejects.toMatchObject({code:'ACTIVATION_EXPIRED'});
  await db.user.update({where:{user_id:c.user_id},data:{no_referensi:'LEGACY1234'}});
  await expect(verifyUserPhone({raw_phone:c.user.phone,noRef:'LEGACY1234'})).rejects.toMatchObject({code:'ACTIVATION_INVALID'});
  expect(generateSaleTransactionsFromRunchise).not.toHaveBeenCalled();
  await expect(sendUserReferenceCode(c.user_id)).resolves.toHaveProperty('text');
});
test('migration refuses legacy active duplicates without deleting entitlements',async()=>{
  const fs=require('fs');
  const sql=fs.readFileSync(require('path').join(__dirname,'../prisma/migrations/20261204000000_security_invariants/migration.sql'),'utf8').split(';')[0];
  await db.$executeRawUnsafe('DROP INDEX "UserBirthdayTreat_active_promo_code_key"');
  try {
    await db.userBirthdayTreat.createMany({data:['a','b'].map(customer_id=>({customer_id,treat_year:2026,birthday_date:new Date(),promo_code_id:'legacy-duplicate'}))});
    await expect(db.$executeRawUnsafe(sql)).rejects.toThrow();
    expect(await db.userBirthdayTreat.count()).toBe(2);
  } finally {
    // Fixture cleanup in the guarded disposable database, never production.
    await db.userBirthdayTreat.deleteMany();
    await db.$executeRawUnsafe(sql);
  }
});
test('claim racing expiration either keeps its reservation or releases it, never both',async()=>{
  await promo();const c=await customer();await handleBirthdayCustomer(c);
  await db.userBirthdayTreat.updateMany({data:{created_at:new Date(Date.now()-23*3600000)}});
  await Promise.allSettled([claimCustomerBirthdayTreat(c.user_id),expireOldBirthdayTreats({now:new Date(Date.now()+2*3600000)})]);
  const treat=await db.userBirthdayTreat.findFirst();const code=await db.promoCode.findFirst();
  expect(['claimed','expired_unclaimed']).toContain(treat.status);
  expect(code.is_claimed).toBe(treat.status==='claimed');
  expect(await db.redeemTransaction.count()).toBe(treat.status==='claimed'?1:0);
});
