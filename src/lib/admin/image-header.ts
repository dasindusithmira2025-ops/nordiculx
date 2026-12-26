/**
 * Reads the format and pixel size from an image's header, for servers that
 * cannot run Sharp. It does not decode the pixels.
 */
export function readImageHeader(bytes: Buffer) {
  if (
    bytes.length >= 24 &&
    bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
    bytes.toString('ascii', 12, 16) === 'IHDR'
  ) {
    return size('png', bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  }

  if (
    bytes.length >= 30 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8X') {
      return size(
        'webp',
        bytes.readUIntLE(24, 3) + 1,
        bytes.readUIntLE(27, 3) + 1,
      );
    }
    if (chunk === 'VP8 ') {
      return size(
        'webp',
        bytes.readUInt16LE(26) & 0x3fff,
        bytes.readUInt16LE(28) & 0x3fff,
      );
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return size('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    return null;
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= bytes.length && bytes[offset] === 0xff) {
      const marker = bytes[offset + 1]!;
      // Start-of-frame markers, excluding the table markers in the same range.
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker)
      ) {
        return size(
          'jpg',
          bytes.readUInt16BE(offset + 7),
          bytes.readUInt16BE(offset + 5),
        );
      }
      // A marker may be preceded by fill bytes.
      offset += marker === 0xff ? 1 : 2 + bytes.readUInt16BE(offset + 2);
    }
  }

  return null;
}

function size(
  extension: 'jpg' | 'png' | 'webp',
  width: number,
  height: number,
) {
  return width > 0 && height > 0 ? { extension, width, height } : null;
}
