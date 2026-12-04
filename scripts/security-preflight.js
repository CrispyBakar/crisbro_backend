// Read-only audit. Explicit connection required; never loads .env implicitly.
const { PrismaClient } = require('@prisma/client');
const { validRedirect } = require('../src/lib/redirectUrl');
if (!process.env.SECURITY_AUDIT_DATABASE_URL) throw new Error('Set SECURITY_AUDIT_DATABASE_URL explicitly to the approved audit database');
const db = new PrismaClient({datasources:{db:{url:process.env.SECURITY_AUDIT_DATABASE_URL}}});
(async()=>{
  const conflicts = await db.$queryRaw`SELECT promo_code_id, COUNT(*)::int AS count FROM "UserBirthdayTreat" WHERE status IN ('pending','claimed') GROUP BY promo_code_id HAVING COUNT(*) > 1`;
  const inconsistent = await db.$queryRaw`SELECT t.user_birthday_id FROM "UserBirthdayTreat" t LEFT JOIN "PromoCode" p ON p.promo_code_id=t.promo_code_id WHERE t.status IN ('pending','claimed') AND (p.promo_code_id IS NULL OR p.is_claimed=false)`;
  const banners = await db.banner.findMany({select:{banner_id:true,redirect_type:true,url:true}});
  const invalid_banner_ids = banners.filter(b=>!validRedirect(b.redirect_type,b.url)).map(b=>b.banner_id);
  // Print only identifiers/counts, never raw URLs or references.
  console.log(JSON.stringify({conflicts,inconsistent,invalid_banner_ids},null,2));
  if(conflicts.length || inconsistent.length || invalid_banner_ids.length) process.exitCode=1;
})().catch(()=>{console.error('Security preflight failed');process.exitCode=1;}).finally(()=>db.$disconnect());
