import { crc32, deflateRawSync } from 'node:zlib';

export const portableEntries = [
  ['Art-Studio.exe', 'inert executable fixture'],
  ['frontend/dist/index.html', '<!doctype html><title>Fixture</title>'],
  ['portable.flag', ''],
];

export function portableZip(entries = portableEntries, { zip64 = false, deflate = false, comment = '' } = {}) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text, attributes = 0, zip64CompressedSize] of entries) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(text);
    const compressed = deflate && data.length ? deflateRawSync(data) : data;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(deflate && data.length ? 8 : 0, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    local.push(header, nameBytes, compressed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(zip64 ? 45 : 20, 4);
    entry.writeUInt16LE(zip64 ? 45 : 20, 6);
    header.copy(entry, 8, 6, 10);
    header.copy(entry, 16, 14, 28);
    entry.writeUInt32LE(attributes, 38);
    entry.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);
    central.push(entry, nameBytes);
    if (zip64) {
      const extra = Buffer.alloc(28);
      entry.writeUInt32LE(0xffffffff, 20);
      entry.writeUInt32LE(0xffffffff, 24);
      extra.writeUInt16LE(1);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(data.length), 4);
      extra.writeBigUInt64LE(zip64CompressedSize ?? BigInt(compressed.length), 12);
      extra.writeBigUInt64LE(BigInt(offset), 20);
      entry.writeUInt16LE(extra.length, 30);
      central.push(extra);
    }
    offset += header.length + nameBytes.length + compressed.length;
  }

  const directory = Buffer.concat(central);
  const commentBytes = Buffer.from(comment);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 8);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : directory.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  end.writeUInt16LE(commentBytes.length, 20);
  if (!zip64) return Buffer.concat([...local, directory, end, commentBytes]);

  const extended = Buffer.alloc(56);
  extended.writeUInt32LE(0x06064b50);
  extended.writeBigUInt64LE(44n, 4);
  extended.writeUInt16LE(45, 12);
  extended.writeUInt16LE(45, 14);
  extended.writeBigUInt64LE(BigInt(entries.length), 24);
  extended.writeBigUInt64LE(BigInt(entries.length), 32);
  extended.writeBigUInt64LE(BigInt(directory.length), 40);
  extended.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50);
  locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([...local, directory, extended, locator, end, commentBytes]);
}
