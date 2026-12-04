const crypto = require("node:crypto");
const { PrismaRateLimitStore } = require("./rateLimit");
const stores = Object.fromEntries(["issue", "verify"].map(action => {
  const store = new PrismaRateLimitStore(`activation:${action}`);
  store.init({ windowMs: 15 * 60000 });
  return [action, store];
}));
async function limitActivation(action, identifiers) {
  const limit = action === "issue" ? 5 : 10;
  for (const id of identifiers) {
    const key = crypto.createHash("sha256").update(id).digest("hex");
    const { totalHits } = await stores[action].increment(key);
    if (totalHits > limit) throw Object.assign(new Error("Too many activation attempts"), {
      statusCode: 429, code: "ACTIVATION_RATE_LIMITED", expose: true,
    });
  }
}
module.exports = { limitActivation };
