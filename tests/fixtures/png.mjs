import { crc32, deflateSync } from 'node:zlib';

export function chunk(type, data) {
  const buffer = Buffer.alloc(data.length + 12);
  buffer.writeUInt32BE(data.length);
  buffer.write(type, 4);
  data.copy(buffer, 8);
  buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4);
  return buffer;
}

// A generated RGB PNG fixture, never copied into the production assets.
export function makePng(width = 1200, size = 0) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(630, 4);
  header[8] = 8;
  header[9] = 2;
  const base = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * 630))), chunk('IEND', Buffer.alloc(0))];
  if (size) base.splice(2, 0, chunk('paDd', Buffer.alloc(size - Buffer.concat(base).length - 12)));
  return Buffer.concat(base);
}
