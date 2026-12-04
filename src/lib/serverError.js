const safeLogger = require("./safeLogger");
const crypto = require("crypto");

const GENERIC_MESSAGE =
  "Terjadi kesalahan pada server. Sebutkan kode error berikut bila menghubungi admin.";

function httpStatusOf(error) {
  const status = Number(error?.status ?? error?.statusCode);
  return Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : 500;
}

// Only allowlisted error metadata reaches logs; raw messages/stacks are dropped.
// Client cukup menerima pesan generik dan error_id untuk dicocokkan dengan log.
// Pengecualian: error 4xx yang ditandai `expose` (konvensi http-errors, mis.
// JSON body tidak valid atau body terlalu besar) aman ditampilkan apa adanya.
function respondWithServerError(res, error, context = "Unhandled error") {
  const errorId = crypto.randomBytes(4).toString("hex");
  const status = httpStatusOf(error);
  const isClientError = status < 500 && error?.expose === true;
  const publicMessage = error?.type === "entity.parse.failed" ? "Invalid JSON body" : error.message;

  if (isClientError) {
    safeLogger.warn("request.rejected", { error_id: errorId, status }, error);
    return res.status(status).json({ message: publicMessage, error_id: errorId, ...(error.code ? { code: error.code } : {}) });
  }

  safeLogger.error("request.failed", { error_id: errorId, status }, error);

  // 4xx tanpa `expose` dianggap bug server agar detailnya tidak bocor.
  return res.status(status >= 500 ? status : 500).json({
    message: GENERIC_MESSAGE,
    error_id: errorId,
  });
}

module.exports = { respondWithServerError, GENERIC_MESSAGE };
