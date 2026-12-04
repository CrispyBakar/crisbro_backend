const crypto = require("node:crypto");
const { normalizePhone } = require("./phoneNumber");
function activationError(code = "ACTIVATION_INVALID") {
  return Object.assign(new Error("Activation reference invalid, expired or consumed; request a fresh reference"), {
    statusCode: 400, code, expose: true,
  });
}
function hashReference(token, userId, phone) {
  return crypto.createHash("sha256").update(JSON.stringify(["phone_activation", userId, normalizePhone(phone), token])).digest("hex");
}
function createReference(userId, phone) {
  const configured = Number(process.env.ACTIVATION_TTL_MINUTES);
  const ttl = Number.isFinite(configured) && configured > 0 ? configured : 15;
  const token = `${crypto.randomBytes(32).toString("hex")}.${Math.floor(Date.now() + ttl * 60000).toString(36)}`;
  return { token, hash: hashReference(token, userId, phone) };
}
function checkReference(token, userId, phone) {
  const match = typeof token === "string" && /^[a-f0-9]{64}\.([a-z0-9]{1,11})$/.exec(token);
  if (!match) throw activationError();
  if (parseInt(match[1], 36) <= Date.now()) throw activationError("ACTIVATION_EXPIRED");
  return hashReference(token, userId, phone);
}
module.exports = { createReference, checkReference, activationError };
