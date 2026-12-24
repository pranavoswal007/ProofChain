import fs from 'fs';
import path from 'path';

const DOCK_PHOTO_PATH = path.resolve(process.cwd(), 'e2e/fixtures/dock-pallet.jpg');

export function buildDecodableJpegNoExif(): Buffer {
  return fs.readFileSync(DOCK_PHOTO_PATH);
}

function parseOffsetMinutes(offsetStr: string): number {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(offsetStr.trim());
  if (!m) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3]));
}

function formatExifWallClock(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}:${mm}:${dd} ${hh}:${min}:${ss}`;
}

export function buildDecodableJpegWithCurrentExif(offsetTimeOriginal = '+05:30'): Buffer {
  const base = buildDecodableJpegNoExif();
  const makeBuf = Buffer.from('ProofCam\0', 'ascii');
  const modelBuf = Buffer.from('Dock-1\0', 'ascii');
  const offsetMinutes = parseOffsetMinutes(offsetTimeOriginal);
  // Wall clock in EXIF is local time at offsetTimeOriginal; add 2s grace above po.createdAt
  const localWallDate = new Date(Date.now() + offsetMinutes * 60 * 1000 + 2000);
  const dateBuf = Buffer.from(`${formatExifWallClock(localWallDate)}\0`, 'ascii');
  const offsetBuf = Buffer.from(`${offsetTimeOriginal}\0`, 'ascii');

  const exifIfdOffset = 68;
  const exifIfdSize = 2 + 2 * 12 + 4;
  const dateDataOffset = exifIfdOffset + exifIfdSize;
  const offsetDataOffset = dateDataOffset + dateBuf.length;
  const totalSize = offsetDataOffset + offsetBuf.length;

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

  tiff.writeUInt16BE(2, exifIfdOffset);
  tiff.writeUInt16BE(0x9003, exifIfdOffset + 2);
  tiff.writeUInt16BE(2, exifIfdOffset + 4);
  tiff.writeUInt32BE(dateBuf.length, exifIfdOffset + 6);
  tiff.writeUInt32BE(dateDataOffset, exifIfdOffset + 10);
  dateBuf.copy(tiff, dateDataOffset);

  tiff.writeUInt16BE(0x9011, exifIfdOffset + 14);
  tiff.writeUInt16BE(2, exifIfdOffset + 16);
  tiff.writeUInt32BE(offsetBuf.length, exifIfdOffset + 18);
  tiff.writeUInt32BE(offsetDataOffset, exifIfdOffset + 22);
  offsetBuf.copy(tiff, offsetDataOffset);
  tiff.writeUInt32BE(0, exifIfdOffset + 26);

  const exifHeader = Buffer.from('Exif\0\0', 'ascii');
  const app1Payload = Buffer.concat([exifHeader, tiff]);
  const app1Length = Buffer.alloc(2);
  app1Length.writeUInt16BE(app1Payload.length + 2, 0);

  return Buffer.concat([
    base.subarray(0, 2),
    Buffer.from([0xff, 0xe1]),
    app1Length,
    app1Payload,
    base.subarray(2),
  ]);
}
