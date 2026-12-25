import { inflateSync, inflateRawSync } from "node:zlib";

const TEXT_DECODER_UTF8 = new TextDecoder("utf-8", { fatal: false });

// Precomputed IEEE 802.3 CRC32 lookup table
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

/**
 * Compute standard IEEE 802.3 CRC32 over a Uint8Array/Buffer slice.
 */
export function crc32(bytes, start = 0, end = bytes.length) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Format bytes as uppercase hex string (with optional max length preview).
 */
export function formatHex(bytes, maxBytes = 16) {
  const len = Math.min(bytes.length, maxBytes);
  const parts = [];
  for (let i = 0; i < len; i++) {
    parts.push(bytes[i].toString(16).padStart(2, "0").toUpperCase());
  }
  const suffix = bytes.length > maxBytes ? ` ... (${bytes.length} bytes)` : "";
  return parts.join(" ") + suffix;
}

/**
 * Parse a hex string ("89 50 4E 47"), ASCII string, or byte array into Uint8Array.
 */
export function toExpectedBytes(expected) {
  if (expected instanceof Uint8Array) return expected;
  if (Array.isArray(expected)) return Uint8Array.from(expected);
  if (typeof expected === "string") {
    if (expected.startsWith("hex:")) {
      const hex = expected.slice(4).replace(/\s+/g, "");
      if (hex.length % 2 !== 0) {
        throw new Error(`Invalid hex magic string: ${expected}`);
      }
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++) {
        out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return out;
    }
    const out = new Uint8Array(expected.length);
    for (let i = 0; i < expected.length; i++) {
      out[i] = expected.charCodeAt(i) & 0xff;
    }
    return out;
  }
  throw new Error(`Unsupported magic expectation: ${typeof expected}`);
}

export class BinaryParseError extends Error {
  constructor(message, offset) {
    super(`${message} (at offset 0x${offset.toString(16)} / ${offset})`);
    this.name = "BinaryParseError";
    this.offset = offset;
  }
}

/**
 * Zero-dependency BinaryReader over Buffer / Uint8Array.
 * Tracks both local offset and root-relative global offset for sub-slices.
 */
export class BinaryReader {
  /**
   * @param {Uint8Array | Buffer | ArrayBuffer} input
   * @param {{ baseOffset?: number, rootBytes?: Uint8Array }} [options]
   */
  constructor(input, options = {}) {
    if (input instanceof ArrayBuffer) {
      this.bytes = new Uint8Array(input);
    } else if (ArrayBuffer.isView(input)) {
      this.bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else {
      throw new TypeError("BinaryReader requires a Buffer, Uint8Array, or ArrayBuffer");
    }
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.length = this.bytes.byteLength;
    this.offset = 0;
    this.bitPos = 0; // 0..7 within current byte when reading bitfields
    this.baseOffset = options.baseOffset ?? 0;
    this.rootBytes = options.rootBytes ?? this.bytes;
  }

  tell() {
    return this.offset;
  }

  globalTell() {
    return this.baseOffset + this.offset;
  }

  remaining() {
    return Math.max(0, this.length - this.offset);
  }

  eof() {
    return this.offset >= this.length;
  }

  align() {
    if (this.bitPos !== 0) {
      this.offset += 1;
      this.bitPos = 0;
    }
  }

  seek(offset) {
    const pos = Number(offset);
    if (!Number.isInteger(pos) || pos < 0 || pos > this.length) {
      throw new BinaryParseError(`Seek out of bounds: ${pos} (length ${this.length})`, this.globalTell());
    }
    this.bitPos = 0;
    this.offset = pos;
  }

  seekGlobal(globalOffset) {
    const local = Number(globalOffset) - this.baseOffset;
    this.seek(local);
  }

  skip(count) {
    this.align();
    this.seek(this.offset + Number(count));
  }

  _ensure(n) {
    this.align();
    if (n < 0 || this.offset + n > this.length) {
      throw new BinaryParseError(
        `Unexpected EOF: needed ${n} byte(s), only ${this.remaining()} remaining`,
        this.globalTell()
      );
    }
  }

  u8() {
    this._ensure(1);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  i8() {
    this._ensure(1);
    const v = this.view.getInt8(this.offset);
    this.offset += 1;
    return v;
  }

  u16le() {
    this._ensure(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  u16be() {
    this._ensure(2);
    const v = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return v;
  }

  i16le() {
    this._ensure(2);
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  i16be() {
    this._ensure(2);
    const v = this.view.getInt16(this.offset, false);
    this.offset += 2;
    return v;
  }

  u32le() {
    this._ensure(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  u32be() {
    this._ensure(4);
    const v = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return v;
  }

  i32le() {
    this._ensure(4);
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  i32be() {
    this._ensure(4);
    const v = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return v;
  }

  u64le() {
    this._ensure(8);
    const v = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    return v;
  }

  u64be() {
    this._ensure(8);
    const v = this.view.getBigUint64(this.offset, false);
    this.offset += 8;
    return v;
  }

  i64le() {
    this._ensure(8);
    const v = this.view.getBigInt64(this.offset, true);
    this.offset += 8;
    return v;
  }

  i64be() {
    this._ensure(8);
    const v = this.view.getBigInt64(this.offset, false);
    this.offset += 8;
    return v;
  }

  f32le() {
    this._ensure(4);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  f32be() {
    this._ensure(4);
    const v = this.view.getFloat32(this.offset, false);
    this.offset += 4;
    return v;
  }

  f64le() {
    this._ensure(8);
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  f64be() {
    this._ensure(8);
    const v = this.view.getFloat64(this.offset, false);
    this.offset += 8;
    return v;
  }

  /**
   * Read an unsigned bitfield of width n (1..53 bits), MSB-first across byte boundaries.
   */
  bits(n) {
    if (!Number.isInteger(n) || n < 1 || n > 53) {
      throw new BinaryParseError(`bits(n) requires integer 1..53, got ${n}`, this.globalTell());
    }
    let result = 0;
    let remainingBits = n;
    while (remainingBits > 0) {
      if (this.offset >= this.length) {
        throw new BinaryParseError(`Unexpected EOF while reading ${n}-bit bitfield`, this.globalTell());
      }
      const avail = 8 - this.bitPos;
      const take = Math.min(avail, remainingBits);
      const byte = this.bytes[this.offset];
      const shift = avail - take;
      const mask = (1 << take) - 1;
      const chunk = (byte >>> shift) & mask;
      result = result * (2 ** take) + chunk;
      this.bitPos += take;
      if (this.bitPos === 8) {
        this.bitPos = 0;
        this.offset += 1;
      }
      remainingBits -= take;
    }
    return result;
  }

  bytesSlice(len) {
    const n = Number(len);
    this._ensure(n);
    const slice = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return slice;
  }

  ascii(len) {
    const slice = this.bytesSlice(len);
    let out = "";
    for (let i = 0; i < slice.length; i++) {
      out += String.fromCharCode(slice[i]);
    }
    return out;
  }

  utf8(len) {
    const slice = this.bytesSlice(len);
    return TEXT_DECODER_UTF8.decode(slice);
  }

  /**
   * Read a null-terminated C-string (consumes the trailing 0x00 byte if present).
   */
  cstr(maxLen = this.remaining()) {
    this.align();
    const limit = Math.min(this.length, this.offset + Number(maxLen));
    const start = this.offset;
    let end = start;
    while (end < limit && this.bytes[end] !== 0) {
      end++;
    }
    const str = TEXT_DECODER_UTF8.decode(this.bytes.subarray(start, end));
    this.offset = end < limit && this.bytes[end] === 0 ? end + 1 : end;
    return str;
  }

  /**
   * Assert that the next bytes match expected magic bytes.
   */
  magic(expected) {
    const exp = toExpectedBytes(expected);
    const startOffset = this.globalTell();
    const actual = this.bytesSlice(exp.length);
    for (let i = 0; i < exp.length; i++) {
      if (actual[i] !== exp[i]) {
        throw new BinaryParseError(
          `Magic mismatch: expected [${formatHex(exp, exp.length)}], got [${formatHex(actual, actual.length)}]`,
          startOffset
        );
      }
    }
    return actual;
  }

  /**
   * Return a bounded sub-reader of length bytes, advancing this reader past them.
   * Preserves global baseOffset so nested AST nodes keep exact root file offsets.
   */
  subReader(len) {
    const n = Number(len);
    this._ensure(n);
    const childBase = this.baseOffset + this.offset;
    const slice = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return new BinaryReader(slice, {
      baseOffset: childBase,
      rootBytes: this.rootBytes,
    });
  }

  /**
   * Inflate a zlib or raw-deflate sub-stream into a new BinaryReader.
   */
  inflateSubReader(len, mode = "zlib") {
    const compressed = this.bytesSlice(len);
    const inflated = mode === "raw" ? inflateRawSync(compressed) : inflateSync(compressed);
    return new BinaryReader(inflated, { baseOffset: 0 });
  }
}
