export type DetectedMimeType =
  'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | 'image/heif' | 'application/pdf';

const EXTENSION_MAP: Record<DetectedMimeType, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'application/pdf': '.pdf',
};

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx']);
const HEIF_BRANDS = new Set(['mif1', 'msf1', 'heif']);

/**
 * Validates file binary contents by magic bytes (ignoring client-supplied filename/MIME).
 * Supports JPEG, PNG, WEBP, HEIC/HEIF (ISO BMFF ftyp brands), and PDF.
 * Explicitly rejects SVG/XML payloads to prevent stored XSS.
 */
export function detectMagicBytes(
  buffer: Buffer,
): { mimeType: DetectedMimeType; ext: string } | null {
  if (!buffer || buffer.length < 4) {
    return null;
  }

  const headText = buffer
    .subarray(0, Math.min(256, buffer.length))
    .toString('utf8')
    .trimStart()
    .toLowerCase();
  if (headText.startsWith('<svg') || headText.startsWith('<?xml') || headText.includes('<svg')) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: EXTENSION_MAP['image/jpeg'] };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: EXTENSION_MAP['image/png'] };
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: EXTENSION_MAP['image/webp'] };
  }

  // HEIC / HEIF: ISO BMFF "ftyp" at offset 4..8 and brand at offset 8..12 (or compatible brands)
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const majorBrand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    if (HEIC_BRANDS.has(majorBrand)) {
      return { mimeType: 'image/heic', ext: EXTENSION_MAP['image/heic'] };
    }
    if (HEIF_BRANDS.has(majorBrand)) {
      return { mimeType: 'image/heif', ext: EXTENSION_MAP['image/heif'] };
    }
    // Also check compatible brands list inside the ftyp box
    const boxSize = Math.min(buffer.length, buffer.readUInt32BE(0));
    for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
      const compat = buffer
        .subarray(offset, offset + 4)
        .toString('ascii')
        .toLowerCase();
      if (HEIC_BRANDS.has(compat)) {
        return { mimeType: 'image/heic', ext: EXTENSION_MAP['image/heic'] };
      }
      if (HEIF_BRANDS.has(compat)) {
        return { mimeType: 'image/heif', ext: EXTENSION_MAP['image/heif'] };
      }
    }
  }

  // PDF: "%PDF-"
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mimeType: 'application/pdf', ext: EXTENSION_MAP['application/pdf'] };
  }

  return null;
}

export function isPngBuffer(buffer: Buffer): boolean {
  return detectMagicBytes(buffer)?.mimeType === 'image/png';
}

export function isHeicOrHeif(mimeType: string): boolean {
  return mimeType === 'image/heic' || mimeType === 'image/heif';
}
