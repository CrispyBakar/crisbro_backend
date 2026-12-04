// Logs are an allowlist, not a blacklist: unknown payload fields and free-form
// messages (including Axios bodies, URLs, headers and stacks) never leave here.
const SAFE_KEY = /^(event|request_id|error_id|user_id|customer_id|promo_code_id|session_id|job_id|status|statusCode|count|total|sent|failed|skipped|code|name)$/;
function sanitize(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object") return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);
  const out = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    if (!SAFE_KEY.test(key)) continue;
    const item = value[key];
    if (typeof item === "number" || typeof item === "boolean") out[key] = item;
    else if (typeof item === "string" && (
      (key.endsWith("_id") && /^[a-f0-9-]{8,64}$/i.test(item)) ||
      (key === "code" && /^(P\d{4}|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ACTIVATION_INVALID|ACTIVATION_EXPIRED|ACTIVATION_RATE_LIMITED|SESSION_INVALID)$/.test(item)) ||
      (key === "name" && /^(Error|AxiosError|PrismaClientKnownRequestError)$/.test(item))
    )) out[key] = item;
  }
  if (value.response && Number.isInteger(value.response.status)) out.status = value.response.status;
  return out;
}
function write(level, event, ...details) {
  // Call sites use static event identifiers. Never accept arbitrary message text.
  const safeEvent = /^[a-zA-Z0-9_.:-]{1,120}$/.test(event) ? event : "application.event";
  console[level](JSON.stringify({ event: safeEvent, details: details.map(v => sanitize(v)).filter(Boolean) }));
}
module.exports = { sanitize, ...Object.fromEntries(["log", "info", "warn", "error"].map(level => [level, (event, ...details) => write(level, event, ...details)])) };
