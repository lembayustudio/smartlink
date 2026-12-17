import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const defaultDir = fileURLToPath(new URL('../src/assets/images/og/', import.meta.url));
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const maxBytes = 1_000_000;
const targetBytes = 300_000;

export function validImageName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9_-]*\.(?:jpe?g|png)$/i.test(name);
}

const ogWidth = 1200;
const ogHeight = 630;
const isPng = name => /\.png$/i.test(name);

function dimensions(width, height) {
  if (width !== ogWidth || height !== ogHeight) {
    throw new Error(`expected ${ogWidth}x${ogHeight} pixels`);
  }
}

// Check container structure and frame dimensions, not colour fidelity or visual quality.
function png(bytes) {
  if (!bytes.subarray(0, 8).equals(signature)) return false;
  let hasData = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(pos);
    const type = bytes.toString('latin1', pos + 4, pos + 8);
    const end = pos + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(pos + 4, end)) !== bytes.readUInt32BE(end)) {
      return false;
    }
    if (pos === 8 && type !== 'IHDR') return false;
    if (type === 'IHDR') {
      if (pos !== 8 || size !== 13) return false;
      dimensions(bytes.readUInt32BE(pos + 8), bytes.readUInt32BE(pos + 12));
      if (![2, 6].includes(bytes[pos + 17])) throw new Error('expected RGB PNG');
    }
    if (type === 'IDAT' && size > 0) hasData = true;
    if (type === 'IEND') return hasData && size === 0 && end + 4 === bytes.length;
    pos = end + 4;
  }
  return false;
}

function jpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let frame = false;
  let scan = false;
  let pos = 2;
  while (pos < bytes.length) {
    if (bytes[pos++] !== 0xff) return false;
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (marker === 0xd9) return scan && pos === bytes.length;
    if (pos + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(pos);
    if (length < 2 || pos + length > bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (frame || length !== 17 || bytes[pos + 7] !== 3) return false;
      dimensions(bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 3));
      frame = true;
    }
    pos += length;
    if (marker !== 0xda) continue;
    if (!frame || length < 8) return false;
    // Scan data may contain stuffed FF bytes and restart markers.
    const start = pos;
    while (pos < bytes.length) {
      pos = bytes.indexOf(0xff, pos);
      if (pos === -1) return false;
      const next = bytes[pos + 1];
      if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
      pos += 2;
    }
    if (pos === start) return false;
    scan = true;
  }
  return false;
}

// The schema admits basenames only. Refuse links in both file and directory paths.
export async function checkImages(images, errors, directory = defaultDir, imageFiles) {
  const warnings = [];
  for (const [name, field] of images) {
    try {
      if (!validImageName(name)) throw new Error('invalid image name');
      const path = join(directory, name);
      const stat = await lstat(path);
      if (!stat.isFile() || await realpath(path) !== resolve(path)) {
        throw new Error('expected a regular local file without symlinks');
      }
      if (stat.size > maxBytes) throw new Error('image exceeds 1 MB');
      const bytes = await readFile(path);
      if (bytes.length !== stat.size) throw new Error('image changed while reading');
      if (!(isPng(name) ? png(bytes) : jpeg(bytes))) {
        throw new Error('invalid or mismatched JPEG/PNG');
      }
      // Pass the exact inspected bytes to the build, without reopening the path.
      imageFiles?.set(name, bytes);
      if (stat.size > targetBytes) warnings.push(`${field}: above 300 KB target`);
    } catch (error) {
      errors.push(`${field}: ${error.code || error.message} (${name})`);
    }
  }
  return warnings;
}

// Only consume validated, publishable buffers from loadValidatedConfig.
// Keep URL paths slash-based even on Windows. The output writer uses this same path.
export function mapOgAssets(images, baseUrl) {
  const assets = new Map();
  for (const [name, bytes] of images) {
    const hash = createHash('sha256').update(bytes).digest('hex');
    const dot = name.lastIndexOf('.');
    const path = 'assets/og/' + name.slice(0, dot) + '.' + hash + name.slice(dot);
    assets.set(name, {
      path, bytes,
      url: new URL('/' + path, baseUrl).href,
      type: isPng(name) ? 'image/png' : 'image/jpeg',
      width: String(ogWidth),
      height: String(ogHeight),
    });
  }
  return assets;
}
