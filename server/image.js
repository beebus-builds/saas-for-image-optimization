const sharp = require('sharp');
const { HttpError } = require('./security');

const FORMAT_MAP = {
  jpeg: 'jpeg',
  jpg: 'jpeg',
  png: 'png',
  webp: 'webp',
  gif: 'gif',
  avif: 'avif',
  tiff: 'tiff',
};

function clampQuality(q, fallback) {
  const n = Number.parseInt(q, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(1, n));
}

/**
 * Core Sharp pipeline. Input is an in-memory Buffer (never a temp file),
 * which is what makes this work on Vercel's read-only serverless FS.
 * EXIF orientation is applied via .rotate() before any resize.
 */
async function sharpProcess(inputBuffer, opts = {}) {
  let meta;
  try {
    meta = await sharp(inputBuffer).metadata();
  } catch {
    throw new HttpError(400, 'Unsupported or corrupted image');
  }

  let fmt = meta.format;
  if (opts.format) {
    fmt = FORMAT_MAP[String(opts.format).toLowerCase()];
    if (!fmt) throw new HttpError(400, `Unsupported format: ${opts.format}`);
  } else if (meta.format === 'svg') {
    fmt = 'png';
  }

  const quality = clampQuality(opts.quality, fmt === 'png' ? 80 : 85);

  let pipeline = sharp(inputBuffer).rotate();
  if (opts.width || opts.height) {
    pipeline = pipeline.resize(opts.width || null, opts.height || null, {
      fit: opts.fit || 'contain',
      withoutEnlargement: opts.withoutEnlargement !== false,
    });
  }
  pipeline = pipeline.toFormat(fmt, fmt === 'png' ? { palette: true } : { quality });

  let buffer;
  try {
    buffer = await pipeline.toBuffer();
  } catch (err) {
    throw new HttpError(400, `Could not process image: ${err.message}`);
  }

  const outMeta = await sharp(buffer).metadata();
  return {
    buffer,
    format: outMeta.format,
    width: outMeta.width,
    height: outMeta.height,
    size: buffer.length,
  };
}

async function imageInfo(inputBuffer, fileSize) {
  let meta;
  try {
    meta = await sharp(inputBuffer).metadata();
  } catch {
    throw new HttpError(400, 'Unsupported or corrupted image');
  }
  return {
    width: meta.width,
    height: meta.height,
    format: meta.format,
    size: fileSize,
    space: meta.space,
    channels: meta.channels,
    density: meta.density || null,
    hasAlpha: !!meta.hasAlpha,
    aspectRatio: meta.width && meta.height ? +(meta.width / meta.height).toFixed(4) : null,
  };
}

module.exports = { FORMAT_MAP, sharpProcess, imageInfo, clampQuality };
