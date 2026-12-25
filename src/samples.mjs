import { deflateSync } from "node:zlib";
import { crc32 } from "./reader.mjs";

function makePngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBytes, data, crcBuf]);
}

/**
 * Build a real, valid PNG binary with IHDR, tEXt, zlib-compressed IDAT, and IEND.
 */
export function buildSamplePng({ width = 16, height = 16, colorType = 6, text = "binary-struct-lab" } = {}) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = colorType; // 6 = RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const textPayload = Buffer.concat([Buffer.from("Software\0", "ascii"), Buffer.from(text, "ascii")]);

  // 1 scanline per row: filter byte (0) + minimal pixel data
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const rawScanlines = Buffer.alloc(height * (1 + width * bpp));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * bpp);
    rawScanlines[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * bpp;
      rawScanlines[px] = (x * 16) & 0xff;
      if (bpp >= 3) {
        rawScanlines[px + 1] = (y * 16) & 0xff;
        rawScanlines[px + 2] = 0x99;
      }
      if (bpp === 4) rawScanlines[px + 3] = 0xff;
    }
  }
  const idatPayload = deflateSync(rawScanlines);

  return Buffer.concat([
    sig,
    makePngChunk("IHDR", ihdr),
    makePngChunk("tEXt", textPayload),
    makePngChunk("IDAT", idatPayload),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Build a real, valid ELF64 binary with 1 program header and 2 section headers.
 */
export function buildSampleElf64({ entry = 0x401000n, machine = 62, endian = "le" } = {}) {
  const isBe = endian === "be";
  const ehdrSize = 64;
  const phoff = 64;
  const phentsize = 56;
  const phnum = 1;
  const shoff = ehdrSize + phentsize * phnum; // 120
  const shentsize = 64;
  const shnum = 2;
  const totalSize = shoff + shentsize * shnum;
  const buf = Buffer.alloc(totalSize);

  const w16 = (v, o) => (isBe ? buf.writeUInt16BE(v, o) : buf.writeUInt16LE(v, o));
  const w32 = (v, o) => (isBe ? buf.writeUInt32BE(v, o) : buf.writeUInt32LE(v, o));
  const w64 = (v, o) => (isBe ? buf.writeBigUInt64BE(BigInt(v), o) : buf.writeBigUInt64LE(BigInt(v), o));

  // e_ident
  buf[0] = 0x7f; buf[1] = 0x45; buf[2] = 0x4c; buf[3] = 0x46;
  buf[4] = 2; // ELF64
  buf[5] = isBe ? 2 : 1; // endian
  buf[6] = 1; // version
  buf[7] = 3; // Linux ABI
  buf[8] = 0;

  // ELF64 header
  w16(2, 16); // ET_EXEC
  w16(machine, 18); // EM_X86_64 = 62
  w32(1, 20); // EV_CURRENT
  w64(entry, 24);
  w64(phoff, 32);
  w64(shoff, 40);
  w32(0, 48); // flags
  w16(ehdrSize, 52);
  w16(phentsize, 54);
  w16(phnum, 56);
  w16(shentsize, 58);
  w16(shnum, 60);
  w16(1, 62); // shstrndx

  // Program Header 0 (PT_LOAD)
  w32(1, phoff + 0); // PT_LOAD
  w32(5, phoff + 4); // PF_R | PF_X
  w64(0, phoff + 8);
  w64(0x400000n, phoff + 16);
  w64(0x400000n, phoff + 24);
  w64(totalSize, phoff + 32);
  w64(totalSize, phoff + 40);
  w64(0x1000n, phoff + 48);

  // Section Header 0 (SHT_NULL) -> already zeroed
  // Section Header 1 (SHT_PROGBITS)
  const sh1 = shoff + shentsize;
  w32(1, sh1 + 0); // sh_name
  w32(1, sh1 + 4); // SHT_PROGBITS
  w64(6n, sh1 + 8); // SHF_ALLOC | SHF_EXECINSTR
  w64(entry, sh1 + 16);
  w64(0x100n, sh1 + 24);
  w64(0x40n, sh1 + 32);
  w32(0, sh1 + 40);
  w32(0, sh1 + 44);
  w64(16n, sh1 + 48);
  w64(0n, sh1 + 56);

  return buf;
}

/**
 * Build a real, valid RIFF/WAVE PCM audio binary.
 */
export function buildSampleWav({ channels = 2, sampleRate = 44100, bitsPerSample = 16, numSamples = 16 } = {}) {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;

  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0); // PCM
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(byteRate, 8);
  fmt.writeUInt16LE(blockAlign, 12);
  fmt.writeUInt16LE(bitsPerSample, 14);

  const samples = Buffer.alloc(dataSize);
  for (let i = 0; i < numSamples; i++) {
    const val = Math.round(Math.sin((i / numSamples) * Math.PI * 2) * 16000);
    for (let ch = 0; ch < channels; ch++) {
      samples.writeInt16LE(val, i * blockAlign + ch * 2);
    }
  }

  const fmtHdr = Buffer.alloc(8);
  fmtHdr.write("fmt ", 0, "ascii");
  fmtHdr.writeUInt32LE(fmt.length, 4);

  const dataHdr = Buffer.alloc(8);
  dataHdr.write("data", 0, "ascii");
  dataHdr.writeUInt32LE(samples.length, 4);

  const body = Buffer.concat([Buffer.from("WAVE", "ascii"), fmtHdr, fmt, dataHdr, samples]);
  const riff = Buffer.alloc(8);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(body.length, 4);

  return Buffer.concat([riff, body]);
}

/**
 * Build a real, valid ZIP archive with Local File Header, Central Directory, and EOCD.
 */
export function buildSampleZip({ fileName = "hello.txt", content = "Hello from binary-struct-lab!\n" } = {}) {
  const nameBuf = Buffer.from(fileName, "utf8");
  const dataBuf = Buffer.from(content, "utf8");
  const checksum = crc32(dataBuf);

  // Local File Header
  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4); // version needed
  lfh.writeUInt16LE(0, 6); // flags
  lfh.writeUInt16LE(0, 8); // Stored
  lfh.writeUInt16LE(0x6000, 10); // modTime
  lfh.writeUInt16LE(0x5999, 12); // modDate
  lfh.writeUInt32LE(checksum, 14);
  lfh.writeUInt32LE(dataBuf.length, 18);
  lfh.writeUInt32LE(dataBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);

  const localRecord = Buffer.concat([lfh, nameBuf, dataBuf]);
  const cdOffset = localRecord.length;

  // Central Directory Header
  const cdh = Buffer.alloc(46);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4); // versionMadeBy
  cdh.writeUInt16LE(20, 6); // versionNeeded
  cdh.writeUInt16LE(0, 8);
  cdh.writeUInt16LE(0, 10); // Stored
  cdh.writeUInt16LE(0x6000, 12);
  cdh.writeUInt16LE(0x5999, 14);
  cdh.writeUInt32LE(checksum, 16);
  cdh.writeUInt32LE(dataBuf.length, 20);
  cdh.writeUInt32LE(dataBuf.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt16LE(0, 30);
  cdh.writeUInt16LE(0, 32);
  cdh.writeUInt16LE(0, 34);
  cdh.writeUInt16LE(0, 36);
  cdh.writeUInt32LE(0, 38);
  cdh.writeUInt32LE(0, 42); // localHeaderOffset

  const cdRecord = Buffer.concat([cdh, nameBuf]);

  // End of Central Directory
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdRecord.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localRecord, cdRecord, eocd]);
}

/**
 * Build a real, valid 100-byte SQLite 3 database header (+ optional page body).
 */
export function buildSampleSqlite3({
  pageSize = 4096,
  databaseSizePages = 2,
  fileChangeCounter = 7,
  textEncoding = 1,
  userVersion = 3,
  applicationId = 0x42534c31, // "BSL1"
  sqliteVersionNumber = 3046000,
} = {}) {
  const buf = Buffer.alloc(100);
  buf.write("SQLite format 3\0", 0, "ascii");
  buf.writeUInt16BE(pageSize, 16);
  buf[18] = 1; // writeVersion Legacy
  buf[19] = 1; // readVersion Legacy
  buf[20] = 0; // reservedSpace
  buf[21] = 64; // maxEmbeddedPayloadFraction
  buf[22] = 32; // minEmbeddedPayloadFraction
  buf[23] = 32; // leafPayloadFraction
  buf.writeUInt32BE(fileChangeCounter, 24);
  buf.writeUInt32BE(databaseSizePages, 28);
  buf.writeUInt32BE(0, 32); // firstFreelistTrunkPage
  buf.writeUInt32BE(0, 36); // totalFreelistPages
  buf.writeUInt32BE(4, 40); // schemaCookie
  buf.writeUInt32BE(4, 44); // schemaFormatNumber
  buf.writeUInt32BE(0, 48); // defaultPageCacheSize
  buf.writeUInt32BE(0, 52); // largestRootBtreePage
  buf.writeUInt32BE(textEncoding, 56);
  buf.writeUInt32BE(userVersion, 60);
  buf.writeUInt32BE(0, 64); // incrementalVacuumMode
  buf.writeUInt32BE(applicationId, 68);
  // 72..92 reserved (20 zero bytes)
  buf.writeUInt32BE(fileChangeCounter, 92); // versionValidFor
  buf.writeUInt32BE(sqliteVersionNumber, 96);
  return buf;
}

export function buildSampleBinary(formatId) {
  switch (formatId) {
    case "png": return buildSamplePng();
    case "elf64": return buildSampleElf64();
    case "wav": return buildSampleWav();
    case "zip": return buildSampleZip();
    case "sqlite3": return buildSampleSqlite3();
    default: throw new Error(`No built-in sample generator for format: ${formatId}`);
  }
}
