const crypto = require('crypto');

const STORAGE_BUCKET = 'wishlist-images';
const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
};

function normalizeImageUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null) return { ok: true, value: null };
  if (typeof rawUrl !== 'string') return { ok: false, error: 'URL de imagen inválida.' };

  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: true, value: null };

  if (trimmed.length > 1000) {
    return { ok: false, error: 'La URL de imagen no puede exceder 1000 caracteres.' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Formato de URL de imagen inválido.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'La URL de imagen debe iniciar con http:// o https://.' };
  }

  return { ok: true, value: parsed.href };
}

/**
 * Inspecciona los bytes mágicos reales del archivo para impedir subir
 * SVG/HTML/JS disfrazados de imagen.
 */
function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

function validateImageBuffer(buffer, declaredContentType) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: 'No se recibió contenido de imagen.' };
  }

  if (buffer.length > MAX_IMAGE_BYTES) {
    return { ok: false, error: 'La imagen supera el límite máximo de 3 MB.' };
  }

  const declared = typeof declaredContentType === 'string'
    ? declaredContentType.split(';')[0].trim().toLowerCase()
    : '';

  if (declared && !MIME_TO_EXT[declared]) {
    return { ok: false, error: 'Formato no permitido. Usa JPEG, PNG o WebP.' };
  }

  const detected = detectImageMime(buffer);
  if (!detected || !MIME_TO_EXT[detected]) {
    return { ok: false, error: 'El archivo no es una imagen JPEG, PNG o WebP válida.' };
  }

  if (declared && declared !== detected) {
    return { ok: false, error: 'El tipo de archivo no coincide con su contenido real.' };
  }

  return {
    ok: true,
    mime: detected,
    ext: MIME_TO_EXT[detected],
    size: buffer.length
  };
}

async function uploadItemImageToStorage(supabase, wishlistId, buffer, declaredContentType) {
  const check = validateImageBuffer(buffer, declaredContentType);
  if (!check.ok) return check;

  const objectPath = `${wishlistId}/${crypto.randomUUID()}.${check.ext}`;
  const { error: uploadError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(objectPath, buffer, {
      contentType: check.mime,
      cacheControl: '3600',
      upsert: false
    });

  if (uploadError) {
    return {
      ok: false,
      error: uploadError.message || 'No se pudo subir la imagen a Supabase Storage.'
    };
  }

  const { data: publicData } = supabase.storage
    .from(STORAGE_BUCKET)
    .getPublicUrl(objectPath);

  if (!publicData?.publicUrl) {
    return {
      ok: false,
      error: 'No se pudo obtener la URL pública de la imagen.'
    };
  }

  return {
    ok: true,
    path: objectPath,
    image_url: publicData.publicUrl,
    mime: check.mime,
    size: check.size
  };
}

module.exports = {
  STORAGE_BUCKET,
  MAX_IMAGE_BYTES,
  MIME_TO_EXT,
  normalizeImageUrl,
  detectImageMime,
  validateImageBuffer,
  uploadItemImageToStorage
};
