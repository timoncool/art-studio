import { open } from 'node:fs/promises';

const centralHeaderSize = 46;
const maxCentralSize = 16 * 1024 * 1024;
const max16 = 0xffff;
const max32 = 0xffffffff;
const required = ['Art-Studio.exe', 'frontend/dist/index.html', 'portable.flag'];
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function uint64(buffer, offset) {
  const value = Number(buffer.readBigUInt64LE(offset));
  check(Number.isSafeInteger(value), 'ZIP64 value exceeds safe integer range');
  return value;
}

async function readAt(file, size, position) {
  check(Number.isSafeInteger(position) && position >= 0, 'invalid ZIP record offset');
  const buffer = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const { bytesRead } = await file.read(buffer, read, size - read, position + read);
    check(bytesRead > 0, 'truncated ZIP metadata');
    read += bytesRead;
  }
  return buffer;
}

// PKWARE APPNOTE 4.3.12–4.3.16 and 4.5.3 describe these ZIP records.
async function readDirectoryInfo(file) {
  const { size } = await file.stat();
  const tailSize = Math.min(size, 22 + max16);
  const tail = await readAt(file, tailSize, size - tailSize);
  let index = tail.length - 22;
  for (; index >= 0; index--) {
    if (tail.readUInt32LE(index) === 0x06054b50 && index + 22 + tail.readUInt16LE(index + 20) === tail.length) break;
  }
  check(index >= 0, 'missing ZIP end of central directory');
  const end = tail.subarray(index);
  let boundary = size - tailSize + index;
  check(end.readUInt32LE(4) === 0, 'expected a single-disk ZIP');
  let count = end.readUInt16LE(10);
  check(end.readUInt16LE(8) === count, 'inconsistent ZIP entry counts');
  let length = end.readUInt32LE(12);
  let offset = end.readUInt32LE(16);
  if (count === max16 || length === max32 || offset === max32 || offset + length !== boundary) {
    const locator = await readAt(file, 20, boundary - 20);
    check(locator.readUInt32LE(0) === 0x07064b50, 'missing ZIP64 locator or invalid directory bounds');
    check(locator.readUInt32LE(4) === 0 && locator.readUInt32LE(16) === 1, 'expected a single-disk ZIP64');
    const recordOffset = uint64(locator, 8);
    check(recordOffset <= boundary - 76, 'invalid ZIP64 record offset');
    const record = await readAt(file, 56, recordOffset);
    check(record.readUInt32LE(0) === 0x06064b50 && uint64(record, 4) === boundary - 32 - recordOffset,
      'invalid ZIP64 end of central directory');
    check(record.readBigUInt64LE(16) === 0n && record.readBigUInt64LE(24) === record.readBigUInt64LE(32),
      'expected consistent counts in a single-disk ZIP64');
    const values = [uint64(record, 32), uint64(record, 40), uint64(record, 48)];
    check(count === max16 || count === values[0], 'inconsistent ZIP64 entry count');
    check(length === max32 || length === values[1], 'inconsistent ZIP64 directory length');
    check(offset === max32 || offset === values[2], 'inconsistent ZIP64 directory offset');
    [count, length, offset] = values;
    boundary = recordOffset;
  }
  check(length <= maxCentralSize && offset <= boundary && length === boundary - offset && count * centralHeaderSize <= length,
    'invalid or oversized ZIP central directory');
  return { count, length, offset };
}

function readEntrySizes(header, extra) {
  const values = [header.readUInt32LE(24), header.readUInt32LE(20), header.readUInt32LE(42)];
  if (!values.includes(max32)) return values;

  for (let index = 0; index + 4 <= extra.length;) {
    const end = index + 4 + extra.readUInt16LE(index + 2);
    check(end <= extra.length, 'truncated ZIP extra field');
    if (extra.readUInt16LE(index) === 1) {
      let valueOffset = index + 4;
      return values.map((value) => {
        if (value !== max32) return value;
        check(valueOffset + 8 <= end, 'truncated ZIP64 entry fields');
        const extended = uint64(extra, valueOffset);
        valueOffset += 8;
        return extended;
      });
    }
    index = end;
  }
  throw new Error('missing ZIP64 entry fields');
}

async function checkLocalHeader(file, header, nameBytes, localOffset, compressed, directoryOffset) {
  check(localOffset <= directoryOffset - 30, 'invalid local ZIP header offset');
  const local = await readAt(file, 30, localOffset);
  check(local.readUInt32LE(0) === 0x04034b50 && local.readUInt32LE(6) === header.readUInt32LE(8) &&
    local.readUInt16LE(26) === nameBytes.length, 'local ZIP header disagrees with central directory');
  const dataOffset = localOffset + 30 + nameBytes.length + local.readUInt16LE(28);
  check(dataOffset <= directoryOffset && compressed <= directoryOffset - dataOffset, 'ZIP entry data exceeds pre-directory bounds');
  check(nameBytes.equals(await readAt(file, nameBytes.length, localOffset + 30)),
    'local ZIP name disagrees with central directory');
}

export async function verifyWindowsPortableZip(path) {
  const file = await open(path, 'r');
  try {
    const { count, length, offset } = await readDirectoryInfo(file);
    const directory = await readAt(file, length, offset);
    const files = new Map();
    const windowsPaths = new Set();
    let cursor = 0;
    for (let entry = 0; entry < count; entry++) {
      const header = directory.subarray(cursor, cursor + centralHeaderSize);
      check(header.length === centralHeaderSize && header.readUInt32LE(0) === 0x02014b50, 'invalid ZIP central entry');
      const nameStart = cursor + centralHeaderSize;
      const nameEnd = nameStart + header.readUInt16LE(28);
      const extraEnd = nameEnd + header.readUInt16LE(30);
      cursor = extraEnd + header.readUInt16LE(32);
      check(cursor <= length, 'truncated ZIP central entry');
      check(header.readUInt16LE(34) === 0, 'expected a single-disk ZIP entry');
      const flags = header.readUInt16LE(8);
      const method = header.readUInt16LE(10);
      check((flags & ~0x080e) === 0 && (method === 0 || method === 8), 'unsupported ZIP entry encoding');
      const nameBytes = directory.subarray(nameStart, nameEnd);
      check((flags & 0x0800) || nameBytes.every((byte) => byte < 128), 'non-ASCII ZIP entry name without UTF-8 flag');
      const name = utf8.decode(nameBytes);
      const segments = name.split('/');
      check(segments.every((segment) => segment && !/[\\:*?"<>|\x00-\x1f]|[ .]$/u.test(segment) &&
        !/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(\.|$)/iu.test(segment)),
      'noncanonical ZIP entry name: ' + JSON.stringify(name));
      const windowsName = name.toUpperCase();
      check(!windowsPaths.has(windowsName), 'duplicate ZIP entry: ' + name);
      windowsPaths.add(windowsName);
      const attributes = header.readUInt32LE(38);
      const unixType = attributes >>> 16 & 0xf000;
      check(!(attributes & 0x410) && (!unixType || unixType === 0x8000), 'ZIP entry is not a regular file: ' + name);
      const [size, compressed, localOffset] = readEntrySizes(header, directory.subarray(nameEnd, extraEnd));
      check(method !== 0 || size === compressed, 'inconsistent stored ZIP entry size');
      check(!size || compressed > 0, 'missing ZIP entry data: ' + name);
      await checkLocalHeader(file, header, nameBytes, localOffset, compressed, offset);
      files.set(name, size);
    }
    check(cursor === length, 'ZIP central directory entry count disagrees with its size');
    const sortedPaths = [...windowsPaths].map((name) => name + '/').sort();
    for (let index = 1; index < sortedPaths.length; index++) {
      const parent = sortedPaths[index - 1];
      check(!sortedPaths[index].startsWith(parent), 'ZIP file is also a directory: ' + parent.slice(0, -1));
    }
    for (const name of required) {
      check(files.has(name), 'missing required ZIP entry: ' + name);
      check(name === 'portable.flag' || files.get(name) > 0, 'empty required ZIP entry: ' + name);
    }
  } finally {
    await file.close();
  }
}
