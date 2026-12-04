const sharp = require("sharp");
const FORMATS = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
async function validateImage(file, maxBytes = 2 * 1024 * 1024) {
  if (!file?.buffer?.length || file.buffer.length > maxBytes) throw new Error("Invalid image size");
  const decoder = sharp(file.buffer, { failOn: "warning", limitInputPixels: 16000000, animated: true });
  const metadata = await decoder.metadata();
  if (!FORMATS[metadata.format] || FORMATS[metadata.format] !== file.mime_type ||
      !metadata.width || !metadata.height || metadata.width > 8192 || metadata.height > 8192 ||
      metadata.width * metadata.height > 16000000 || (metadata.pages || 1) > 1) {
    throw new Error("Invalid image format or dimensions");
  }
  // Decode all pixels and re-encode: remove EXIF and appended non-image content.
  const buffer = await decoder.toFormat(metadata.format).toBuffer();
  if (buffer.length > maxBytes) throw new Error("Encoded image too large");
  return { ...file, buffer, size: buffer.length, mime_type: FORMATS[metadata.format] };
}
module.exports = { validateImage };
