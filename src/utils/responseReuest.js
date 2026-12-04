const crypto = require("crypto");
const { respondWithServerError } = require("../lib/serverError");

const successRequest = ({
  res,
  code = 200,
  data,
  message = "Successfully",
}) => {
  return res.status(code).json({
    success: true,
    data: data ?? null,
    message,
  });
};

const badRequest = ({ res, code, error }) => {
  if (Number(code) >= 500) return respondWithServerError(res, { statusCode: code }, "Request failed");
  const errorId = crypto.randomBytes(4).toString("hex");

  if (!error) error = `Error Bad Request with status code ${code}`;

  return res.status(code).json({
    message: error,
    error_id: errorId,
  });
};

module.exports = { successRequest, badRequest, respondWithServerError };
