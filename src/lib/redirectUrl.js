// Validate the browser destination as well as decoded forms, before persistence.
function validRedirect(type, value, allowlist = process.env.BANNER_EXTERNAL_DOMAINS) {
  if (!["disable", "orderulang", "internal", "external"].includes(type)) return false;
  if (type === "disable" || type === "orderulang") {
    if (!value) return true;
    return validRedirect(typeof value === "string" && value.startsWith("/") ? "internal" : "external", value, allowlist);
  }
  if (typeof value !== "string" || !value || value.length > 2048) return false;
  let decoded = value;
  for (let i = 0; i < 4; i++) {
    // eslint-disable-next-line no-control-regex
    if (/[\s\\\u0000-\u001f\u007f]/.test(decoded)) return false;
    if (type !== "external" && (!decoded.startsWith("/") || decoded.startsWith("//"))) return false;
    let next;
    try { next = decodeURIComponent(decoded); } catch { return false; }
    if (next === decoded) break;
    decoded = next;
    if (i === 3) return false;
  }
  try {
    if (type === "external") {
      if (!/^https:\/\//i.test(value) || !/^https:\/\//i.test(decoded)) return false;
      const url = new URL(value);
      if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return false;
      if (value.slice(8).split(/[/?#]/)[0].includes("%")) return false;
      const domains = (allowlist || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
      return !domains.length || domains.includes(url.hostname.toLowerCase());
    }
    return new URL(decoded, "https://internal.invalid").origin === "https://internal.invalid";
  } catch { return false; }
}
function assertRedirect(data) {
  if (!validRedirect(data.redirect_type, data.url)) {
    throw Object.assign(new Error("Invalid banner redirect URL"), {
      statusCode: 422, code: "INVALID_REDIRECT_URL", expose: true,
    });
  }
}
module.exports = { validRedirect, assertRedirect };
