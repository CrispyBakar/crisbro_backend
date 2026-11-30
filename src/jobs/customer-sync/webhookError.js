async function runWebhookStep(step, operation) {
  try {
    return await operation();
  } catch (cause) {
    throw Object.assign(new Error(step, { cause }), { step });
  }
}

function describeWebhookError(error) {
  const causes = [];
  let status;
  const seen = new Set([error]);

  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const httpStatus = cause.response?.status ?? cause.status;
    if (Number.isInteger(httpStatus)) status ??= httpStatus;
    if (cause !== error) {
      causes.push({
        name: cause.name,
        code: cause.code,
        message: cause.code === "RUNCHISE_REQUEST_FAILED" && cause.cause
          ? "Request ke Runchise gagal"
          : cause.message.slice(0, 500),
      });
    }
    if (!cause.cause || seen.has(cause.cause)) break;
    seen.add(cause.cause);
  }

  return { step: error.step, error: error.message, httpStatus: status, causes };
}

module.exports = { runWebhookStep, describeWebhookError };
