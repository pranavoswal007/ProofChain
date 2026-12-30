import multer from 'multer';

export const MAX_EVIDENCE_BYTES = 25 * 1024 * 1024; // 25 MB

/**
 * Multer memoryStorage keeps the raw original buffer intact so SHA-256 hashing
 * and EXIF extraction happen before any storage upload, and file contents are
 * validated by magic bytes rather than client-supplied extensions/headers.
 */
export const uploadEvidenceFile = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_EVIDENCE_BYTES,
  },
});
