const { validateImage } = require("../lib/validatedImage");
const busboy = require("busboy");
const { badRequest } = require("../utils/responseReuest");

// Parser multipart/form-data untuk satu file gambar yang disimpan di memori.
// Field teks masuk ke `req.body`, file masuk ke `req.file`
// ({ buffer, mime_type, filename, size }).
//
// Saat berjalan sebagai server biasa body dibaca dari stream request. Di
// Netlify Functions stream sudah habis dibaca serverless-http, sehingga busboy
// diberi Buffer `req.rawBody` (lihat src/lib/bufferedJsonBody.js).
function imageUpload({ fieldName, maxBytes, allowedMimeTypes }) {
  return function parseImageUpload(req, res, next) {
    if (!req.is("multipart/form-data")) {
      return badRequest({
        res,
        code: 415,
        error: "Content-Type harus multipart/form-data",
      });
    }

    let parser;
    try {
      parser = busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: maxBytes, fields: 20, fieldSize: 8192, fieldNameSize: 100, parts: 21 },
      });
    } catch {
      return badRequest({ res, code: 400, error: "Body multipart tidak valid" });
    }

    const fields = Object.create(null);
    let file = null;
    let uploadError = null;
    let finished = false;

    async function finish(error) {
      if (finished) return;
      finished = true;

      const failure = error || uploadError;
      if (failure) {
        return badRequest({ res, code: failure.code, error: failure.error });
      }

      if (file) {
        try { file = await validateImage(file, maxBytes); }
        catch { return badRequest({ res, code: 422, error: "Invalid image content" }); }
      }
      req.body = fields;
      req.file = file;
      return next();
    }

    parser.on("field", (name, value, info) => {
      if (info.valueTruncated || info.nameTruncated) uploadError = { code: 413, error: "Multipart field too large" };
      fields[name] = value;
    });

    parser.on("file", (name, stream, info) => {
      if (name !== fieldName || uploadError) {
        stream.resume();
        return;
      }

      if (!allowedMimeTypes.includes(info.mimeType)) {
        uploadError = {
          code: 422,
          error: {
            [fieldName]: [`Format harus ${allowedMimeTypes.join(", ")}`],
          },
        };
        stream.resume();
        return;
      }

      const chunks = [];
      stream.on("data", (chunk) => chunks.push(chunk));
      stream.on("limit", () => {
        uploadError = {
          code: 413,
          error: `Ukuran ${fieldName} maksimal ${maxBytes / (1024 * 1024)} MB`,
        };
      });
      stream.on("end", () => {
        if (uploadError) return;
        const buffer = Buffer.concat(chunks);
        file = {
          buffer,
          mime_type: info.mimeType,
          filename: info.filename,
          size: buffer.length,
        };
      });
    });

    for (const event of ["filesLimit", "fieldsLimit", "partsLimit"]) parser.on(event, () => { uploadError = { code: 413, error: "Multipart limit exceeded" }; });

    parser.on("error", () =>
      finish({ code: 400, error: "Body multipart tidak valid" }),
    );
    parser.on("close", () => finish());

    const totalLimit = maxBytes + 192 * 1024;
    if (Number(req.headers["content-length"]) > totalLimit || (Buffer.isBuffer(req.rawBody) && req.rawBody.length > totalLimit)) {
      return finish({ code: 413, error: "Request too large" });
    }
    let received = 0;
    req.on("data", chunk => {
      received += chunk.length;
      if (received > totalLimit) {
        req.unpipe(parser);
        req.resume();
        finish({ code: 413, error: "Request too large" });
      }
    });
    if (Buffer.isBuffer(req.rawBody)) {
      parser.end(req.rawBody);
    } else {
      req.pipe(parser);
    }
  };
}

module.exports = { imageUpload };
