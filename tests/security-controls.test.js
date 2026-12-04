const { validRedirect } = require("../src/lib/redirectUrl");
const { createReference, checkReference } = require("../src/lib/activationReference");
const { isAccountActive } = require("../src/lib/accountPolicy");
const logger = require("../src/lib/safeLogger");
const { validateImage } = require("../src/lib/validatedImage");
const sharp = require("sharp");

test.each(["javascript:alert(1)", "data:text/html,test", "vbscript:evil", "file:///tmp/a", "//evil.test", "https://u:p@example.com", "https:example.com", "https://example.com\\@evil.test", "https://%65xample.com", "https://example.com/%00"])("rejects unsafe external %s", value => {
  expect(validRedirect("external", value)).toBe(false);
});
test.each(["//evil.test", "/%2fexample.com", "/%252fexample.com", "/\\evil.test", "https://evil.test", "/%ZZ", "/%0aevil"])("rejects unsafe internal %s", value => {
  expect(validRedirect("internal", value)).toBe(false);
});
test("valid destinations and exact optional domain allowlist", () => {
  expect(validRedirect("internal", "/offers?id=1#terms")).toBe(true);
  expect(validRedirect("external", "https://example.com/a", "example.com")).toBe(true);
  expect(validRedirect("external", "https://sub.example.com/a", "example.com")).toBe(false);
  expect(validRedirect("disable", "")).toBe(true);
  expect(validRedirect("orderulang", "")).toBe(true);
});
test("reference is random, purpose/identity/phone bound, expiring and legacy incompatible", () => {
  const { token, hash } = createReference("user1", "08123456789");
  expect(createReference("user1", "08123456789").token).not.toBe(token);
  expect(checkReference(token, "user1", "+628123456789")).toBe(hash);
  expect(checkReference(token, "user2", "08123456789")).not.toBe(hash);
  expect(checkReference(token, "user1", "08123456780")).not.toBe(hash);
  expect(() => checkReference("legacy-code", "user1", "08123456789")).toThrow();
  const expired = token.split(".")[0] + ".1";
  expect(() => checkReference(expired, "user1", "08123456789")).toThrow(expect.objectContaining({code: "ACTIVATION_EXPIRED"}));
});
test("account state permits phone onboarding but blocks administrative deactivation", () => {
  expect(isAccountActive({status: "active", phone_verified: false})).toBe(true);
  expect(isAccountActive({status: "inactive"})).toBe(false);
  expect(isAccountActive({status: "active", customer: {status: "suspended"}})).toBe(false);
});
test("logs discard nested PII, Axios payloads, credentials, URLs, arbitrary strings and stack", () => {
  const spy = jest.spyOn(console, "error").mockImplementation(() => {});
  const error = Object.assign(new Error("secret-password"), { code: "ECONNRESET", response: {status: 502, data: {phone: "secret-phone"}}, config: {headers: {authorization: "secret-token"}, url: "https://x/?token=secret-query"} });
  logger.error("integration.failed", error, {nested: {email: "secret-email"}, password_hash: "secret-hash", code: "secret-voucher", no_referensi: "secret-reference"}, "secret-body");
  const output = spy.mock.calls[0][0];
  expect(output).not.toContain("secret");
  expect(output).toContain("ECONNRESET");
  expect(output).toContain("502");
  spy.mockRestore();
});
test.each([['jpeg','image/jpeg'],['png','image/png'],['webp','image/webp']])("decodes valid %s, rejects MIME spoofing and truncation", async (format, mime_type) => {
  const buffer = await sharp({create: {width: 20, height: 20, channels: 3, background: 'red'}}).toFormat(format).toBuffer();
  await expect(validateImage({buffer, mime_type})).resolves.toMatchObject({mime_type});
  await expect(validateImage({buffer, mime_type: "text/plain"})).rejects.toThrow();
  await expect(validateImage({buffer: buffer.subarray(0, buffer.length / 2), mime_type})).rejects.toThrow();
});
test("rejects fake images, oversized buffers and excessive pixel counts", async () => {
  await expect(validateImage({buffer: Buffer.from("not an image"), mime_type: "image/png"})).rejects.toThrow();
  await expect(validateImage({buffer: Buffer.alloc(2097153), mime_type: "image/png"})).rejects.toThrow();
  const buffer = await sharp({create: {width: 4100, height: 4100, channels: 3, background: 'red'}}).png().toBuffer();
  await expect(validateImage({buffer, mime_type: "image/png"})).rejects.toThrow();
});
test('banner creation schema enforces safe redirects',()=>{
  const {createBannerSchema}=require('../src/validation/banner/banner-validation');
  expect(createBannerSchema.safeParse({title:'test',redirect_type:'external',url:'javascript:alert(1)'}).success).toBe(false);
  expect(createBannerSchema.safeParse({title:'test',redirect_type:'external',url:'https://example.com'}).success).toBe(true);
  expect(validRedirect('disable','https://example.com')).toBe(true);
});
