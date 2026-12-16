import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const icons = ['electron/icon.png', 'packaging/known-host.png', 'public/app-icon.png', 'docs/icon.png'];

function topLeftAlpha(png) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  let offset = 8;
  let header = null;
  const data = [];
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const chunk = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') header = chunk;
    else if (type === 'IDAT') data.push(chunk);
    else if (type === 'IEND') break;
    offset += length + 12;
  }
  assert.ok(header, 'PNG header missing');
  assert.equal(header.readUInt32BE(0), 512);
  assert.equal(header.readUInt32BE(4), 512);
  assert.equal(header[8], 8);
  assert.equal(header[9], 6);
  assert.equal(header[12], 0);
  const bytes = zlib.inflateSync(Buffer.concat(data));
  // First scanline: filter byte, then R, G, B, A. The first pixel's left/up predictor is zero for every filter type.
  return bytes[4];
}

test('app icon corners are transparent in every copy', async () => {
  const files = await Promise.all(icons.map((icon) => fs.readFile(path.join(root, icon))));
  for (let index = 0; index < icons.length; index += 1) {
    assert.equal(topLeftAlpha(files[index]), 0, icons[index]);
    assert.ok(files[index].equals(files[0]), `${icons[index]} differs from ${icons[0]}`);
  }
});
