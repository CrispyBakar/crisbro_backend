const MAX_BIGINT = 9223372036854775807n;

function parseSaleTransactionId(value) {
  if (typeof value === "string") {
    if (!/^\d{1,19}$/.test(value)) return null;
  } else if (typeof value !== "bigint" && !Number.isSafeInteger(value)) {
    return null;
  }

  const id = BigInt(value);
  return id > 0n && id <= MAX_BIGINT ? id : null;
}

function saleTransactionIdForJson(id) {
  if (id == null) return null;
  return id <= Number.MAX_SAFE_INTEGER ? Number(id) : id.toString();
}

module.exports = { parseSaleTransactionId, saleTransactionIdForJson };
