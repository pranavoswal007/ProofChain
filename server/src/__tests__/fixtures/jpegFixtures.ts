// 32x32 valid baseline JFIF JPEG (pure pixels, zero EXIF/APP1 metadata)
const STRIPPED_32X32_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAASABIAAD/wAARCAAgACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAC/9oADAMBAAIRAxEAPwD5rooor/Tg+fCiiigD/9D5rooor/Tg+fCiiigD/9k=';

export function buildDecodableJpegNoExif(): Buffer {
  return Buffer.from(STRIPPED_32X32_JPEG_BASE64, 'base64');
}

export function formatExifWallClock(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}:${mm}:${dd} ${hh}:${min}:${ss}`;
}

/**
 * Builds a genuine decodable 32x32 baseline JPEG with an embedded APP1 EXIF block
 * containing Make, Model, DateTimeOriginal, and optional OffsetTimeOriginal.
 */
export function buildDecodableJpegWithExif(dateStr: string, offsetTimeOriginal?: string): Buffer {
  const base = buildDecodableJpegNoExif();
  const makeBuf = Buffer.from('ProofCam\0', 'ascii');
  const modelBuf = Buffer.from('Dock-1\0', 'ascii');
  const dateBuf = Buffer.from(`${dateStr}\0`, 'ascii');
  const offsetBuf = offsetTimeOriginal ? Buffer.from(`${offsetTimeOriginal}\0`, 'ascii') : null;

  const exifEntryCount = offsetBuf ? 2 : 1;
  const exifIfdOffset = 68;
  const exifIfdSize = 2 + exifEntryCount * 12 + 4;
  const dateDataOffset = exifIfdOffset + exifIfdSize;
  const offsetDataOffset = dateDataOffset + dateBuf.length;
  const totalSize = offsetDataOffset + (offsetBuf ? offsetBuf.length : 0);

  const tiff = Buffer.alloc(totalSize);
  tiff.write('MM', 0, 'ascii');
  tiff.writeUInt16BE(0x002a, 2);
  tiff.writeUInt32BE(8, 4);

  tiff.writeUInt16BE(3, 8);
  tiff.writeUInt16BE(0x010f, 10);
  tiff.writeUInt16BE(2, 12);
  tiff.writeUInt32BE(makeBuf.length, 14);
  tiff.writeUInt32BE(50, 18);

  tiff.writeUInt16BE(0x0110, 22);
  tiff.writeUInt16BE(2, 24);
  tiff.writeUInt32BE(modelBuf.length, 26);
  tiff.writeUInt32BE(60, 30);

  tiff.writeUInt16BE(0x8769, 34);
  tiff.writeUInt16BE(4, 36);
  tiff.writeUInt32BE(1, 38);
  tiff.writeUInt32BE(exifIfdOffset, 42);
  tiff.writeUInt32BE(0, 46);

  makeBuf.copy(tiff, 50);
  modelBuf.copy(tiff, 60);

  tiff.writeUInt16BE(exifEntryCount, exifIfdOffset);
  tiff.writeUInt16BE(0x9003, exifIfdOffset + 2);
  tiff.writeUInt16BE(2, exifIfdOffset + 4);
  tiff.writeUInt32BE(dateBuf.length, exifIfdOffset + 6);
  tiff.writeUInt32BE(dateDataOffset, exifIfdOffset + 10);
  dateBuf.copy(tiff, dateDataOffset);

  if (offsetBuf) {
    tiff.writeUInt16BE(0x9011, exifIfdOffset + 14);
    tiff.writeUInt16BE(2, exifIfdOffset + 16);
    tiff.writeUInt32BE(offsetBuf.length, exifIfdOffset + 18);
    tiff.writeUInt32BE(offsetDataOffset, exifIfdOffset + 22);
    offsetBuf.copy(tiff, offsetDataOffset);
    tiff.writeUInt32BE(0, exifIfdOffset + 26);
  } else {
    tiff.writeUInt32BE(0, exifIfdOffset + 14);
  }

  const exifHeader = Buffer.from('Exif\0\0', 'ascii');
  const app1Payload = Buffer.concat([exifHeader, tiff]);
  const app1Length = Buffer.alloc(2);
  app1Length.writeUInt16BE(app1Payload.length + 2, 0);

  // base[0..20] is SOI + APP0 (JFIF); insert APP1 directly after APP0
  return Buffer.concat([
    base.subarray(0, 20),
    Buffer.from([0xff, 0xe1]),
    app1Length,
    app1Payload,
    base.subarray(20),
  ]);
}
