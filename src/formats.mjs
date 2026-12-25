import { readFileSync } from "node:fs";
import { toExpectedBytes } from "./reader.mjs";

export const PNG_SPEC = {
  id: "png",
  name: "PNG Image (ISO/IEC 15948)",
  endian: "be",
  extensions: [".png"],
  description: "Portable Network Graphics file with signature, typed chunks (IHDR, PLTE, tEXt, pHYs, IDAT, IEND), and IEEE CRC32 verification.",
  magic: { offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  enums: {
    ColorType: {
      0: "Grayscale",
      2: "RGB",
      3: "Indexed",
      4: "GrayscaleAlpha",
      6: "RGBA",
    },
    CompressionMethod: { 0: "Deflate/Inflate" },
    FilterMethod: { 0: "Adaptive" },
    InterlaceMethod: { 0: "None", 1: "Adam7" },
    PhysUnit: { 0: "Unknown", 1: "Meter" },
  },
  types: {
    IHDR: {
      doc: "Image header chunk",
      fields: [
        { name: "width", type: "u32be", doc: "Image width in pixels" },
        { name: "height", type: "u32be", doc: "Image height in pixels" },
        { name: "bitDepth", type: "u8", doc: "Bits per sample or palette index" },
        { name: "colorType", type: "u8", enum: "ColorType", doc: "PNG color type" },
        { name: "compressionMethod", type: "u8", enum: "CompressionMethod" },
        { name: "filterMethod", type: "u8", enum: "FilterMethod" },
        { name: "interlaceMethod", type: "u8", enum: "InterlaceMethod" },
      ],
    },
    PaletteEntry: {
      fields: [
        { name: "r", type: "u8" },
        { name: "g", type: "u8" },
        { name: "b", type: "u8" },
      ],
    },
    PLTE: {
      doc: "Color palette entries",
      fields: [
        { name: "entries", type: "PaletteEntry", repeat: "eos" },
      ],
    },
    tEXt: {
      doc: "Uncompressed Latin-1 textual metadata",
      fields: [
        { name: "keyword", type: "cstr", doc: "Metadata keyword" },
        { name: "text", type: "ascii", size: "_remaining", doc: "Metadata text value" },
      ],
    },
    pHYs: {
      doc: "Physical pixel dimensions",
      fields: [
        { name: "pixelsPerUnitX", type: "u32be" },
        { name: "pixelsPerUnitY", type: "u32be" },
        { name: "unitSpecifier", type: "u8", enum: "PhysUnit" },
      ],
    },
    Chunk: {
      fields: [
        { name: "length", type: "u32be", doc: "Chunk payload length in bytes" },
        { name: "type", type: "ascii", size: 4, doc: "4-byte ASCII chunk type" },
        {
          name: "data",
          type: "switch",
          on: "type",
          size: "length",
          cases: {
            IHDR: "IHDR",
            PLTE: "PLTE",
            tEXt: "tEXt",
            pHYs: "pHYs",
          },
          default: { type: "bytes", size: "_remaining" },
        },
        {
          name: "crc",
          type: "u32be",
          doc: "IEEE 802.3 CRC32 over chunk type + data",
          verify: { type: "crc32", start: "_parentStart + 4", end: "_offset" },
        },
      ],
    },
  },
  fields: [
    { name: "signature", type: "magic", expected: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], doc: "8-byte PNG signature" },
    { name: "chunks", type: "Chunk", repeat: "eos", doc: "Sequence of PNG chunks ending with IEND" },
  ],
};

export const ELF64_SPEC = {
  id: "elf64",
  name: "ELF64 Executable & Linkable Format",
  endian: "le",
  extensions: [".elf", ".so", ".o", ".bin"],
  description: "64-bit ELF binary header with dynamic endianness, program header table, and section header table.",
  magic: { offset: 0, bytes: [0x7f, 0x45, 0x4c, 0x46, 0x02] },
  enums: {
    ElfClass: { 1: "ELF32", 2: "ELF64" },
    ElfData: { 1: "LittleEndian", 2: "BigEndian" },
    ElfOsAbi: {
      0: "SystemV",
      3: "Linux",
      6: "Solaris",
      9: "FreeBSD",
      12: "OpenBSD",
    },
    ElfType: {
      0: "ET_NONE",
      1: "ET_REL",
      2: "ET_EXEC",
      3: "ET_DYN",
      4: "ET_CORE",
    },
    ElfMachine: {
      0: "EM_NONE",
      3: "EM_386",
      40: "EM_ARM",
      62: "EM_X86_64",
      183: "EM_AARCH64",
      243: "EM_RISCV",
    },
    ProgramHeaderType: {
      0: "PT_NULL",
      1: "PT_LOAD",
      2: "PT_DYNAMIC",
      3: "PT_INTERP",
      4: "PT_NOTE",
      6: "PT_PHDR",
      1685382481: "PT_GNU_STACK",
    },
    SectionHeaderType: {
      0: "SHT_NULL",
      1: "SHT_PROGBITS",
      2: "SHT_SYMTAB",
      3: "SHT_STRTAB",
      4: "SHT_RELA",
      5: "SHT_HASH",
      6: "SHT_DYNAMIC",
      7: "SHT_NOTE",
      8: "SHT_NOBITS",
      11: "SHT_DYNSYM",
    },
  },
  types: {
    ElfIdent: {
      doc: "16-byte ELF identification array (e_ident)",
      fields: [
        { name: "magic", type: "magic", expected: [0x7f, 0x45, 0x4c, 0x46] },
        { name: "class", type: "u8", enum: "ElfClass" },
        { name: "data", type: "u8", enum: "ElfData" },
        { name: "version", type: "u8" },
        { name: "osabi", type: "u8", enum: "ElfOsAbi" },
        { name: "abiVersion", type: "u8" },
        { name: "pad", type: "bytes", size: 7 },
      ],
    },
    Elf64Header: {
      doc: "ELF64 file header fields following e_ident",
      fields: [
        { name: "type", type: "u16", enum: "ElfType" },
        { name: "machine", type: "u16", enum: "ElfMachine" },
        { name: "version", type: "u32" },
        { name: "entry", type: "u64", doc: "Virtual entry point address" },
        { name: "phoff", type: "u64", doc: "Program header table file offset" },
        { name: "shoff", type: "u64", doc: "Section header table file offset" },
        { name: "flags", type: "u32" },
        { name: "ehsize", type: "u16", doc: "ELF header size (64 bytes)" },
        { name: "phentsize", type: "u16", doc: "Program header entry size (56 bytes)" },
        { name: "phnum", type: "u16", doc: "Number of program headers" },
        { name: "shentsize", type: "u16", doc: "Section header entry size (64 bytes)" },
        { name: "shnum", type: "u16", doc: "Number of section headers" },
        { name: "shstrndx", type: "u16", doc: "Section header string table index" },
      ],
    },
    ProgramHeader64: {
      fields: [
        { name: "p_type", type: "u32", enum: "ProgramHeaderType" },
        { name: "p_flags", type: "u32" },
        { name: "p_offset", type: "u64" },
        { name: "p_vaddr", type: "u64" },
        { name: "p_paddr", type: "u64" },
        { name: "p_filesz", type: "u64" },
        { name: "p_memsz", type: "u64" },
        { name: "p_align", type: "u64" },
      ],
    },
    SectionHeader64: {
      fields: [
        { name: "sh_name", type: "u32", doc: "Offset into .shstrtab" },
        { name: "sh_type", type: "u32", enum: "SectionHeaderType" },
        { name: "sh_flags", type: "u64" },
        { name: "sh_addr", type: "u64" },
        { name: "sh_offset", type: "u64" },
        { name: "sh_size", type: "u64" },
        { name: "sh_link", type: "u32" },
        { name: "sh_info", type: "u32" },
        { name: "sh_addralign", type: "u64" },
        { name: "sh_entsize", type: "u64" },
      ],
    },
  },
  fields: [
    { name: "ident", type: "ElfIdent" },
    { name: "header", type: "Elf64Header", endianExpr: 'ident.data == 2 ? "be" : "le"' },
    {
      name: "programHeaders",
      type: "ProgramHeader64",
      if: "header.phoff > 0 && header.phnum > 0",
      seek: "header.phoff",
      repeat: "header.phnum",
      restore: true,
    },
    {
      name: "sectionHeaders",
      type: "SectionHeader64",
      if: "header.shoff > 0 && header.shnum > 0",
      seek: "header.shoff",
      repeat: "header.shnum",
      restore: true,
    },
  ],
};

export const WAV_SPEC = {
  id: "wav",
  name: "RIFF/WAVE Audio",
  endian: "le",
  extensions: [".wav"],
  description: "RIFF WAVE audio container with fmt, fact, and data chunks plus word-alignment padding.",
  magic: { offset: 0, bytes: "RIFF", extra: { offset: 8, bytes: "WAVE" } },
  enums: {
    AudioFormat: {
      1: "PCM",
      3: "IEEE_Float",
      6: "A_Law",
      7: "Mu_Law",
      65534: "Extensible",
    },
  },
  types: {
    FmtChunk: {
      doc: "WAVE audio format descriptor",
      fields: [
        { name: "audioFormat", type: "u16le", enum: "AudioFormat" },
        { name: "channels", type: "u16le", doc: "Number of audio channels" },
        { name: "sampleRate", type: "u32le", doc: "Samples per second (Hz)" },
        { name: "byteRate", type: "u32le", doc: "sampleRate * channels * bitsPerSample / 8" },
        { name: "blockAlign", type: "u16le", doc: "Bytes per frame" },
        { name: "bitsPerSample", type: "u16le", doc: "Bit depth per sample" },
        { name: "extraParamSize", type: "u16le", if: "_remaining >= 2" },
        { name: "extraParams", type: "bytes", size: "extraParamSize", if: "extraParamSize > 0 && _remaining >= extraParamSize" },
      ],
    },
    FactChunk: {
      fields: [{ name: "sampleLength", type: "u32le" }],
    },
    DataChunk: {
      fields: [{ name: "samples", type: "bytes", size: "_remaining" }],
    },
    RiffChunk: {
      fields: [
        { name: "id", type: "ascii", size: 4 },
        { name: "size", type: "u32le" },
        {
          name: "body",
          type: "switch",
          on: "id",
          size: "size",
          cases: {
            "fmt ": "FmtChunk",
            fact: "FactChunk",
            data: "DataChunk",
          },
          default: { type: "bytes", size: "_remaining" },
        },
        { name: "padByte", type: "u8", if: "size % 2 == 1 && _remaining > 0" },
      ],
    },
  },
  fields: [
    { name: "riffId", type: "magic", expected: "RIFF" },
    { name: "chunkSize", type: "u32le", doc: "Total remaining RIFF size" },
    { name: "format", type: "magic", expected: "WAVE" },
    { name: "chunks", type: "RiffChunk", repeat: "eos" },
  ],
};

export const ZIP_SPEC = {
  id: "zip",
  name: "ZIP Archive (PKWARE APPNOTE)",
  endian: "le",
  extensions: [".zip", ".jar", ".apk", ".ipa"],
  description: "ZIP archive record stream dissecting Local File Headers, Central Directory Headers, and End of Central Directory.",
  magic: { offset: 0, bytes: [0x50, 0x4b, 0x03, 0x04] },
  enums: {
    CompressionMethod: {
      0: "Stored",
      8: "Deflate",
      12: "BZIP2",
      14: "LZMA",
      93: "Zstd",
    },
    RecordSignature: {
      67324752: "LocalFileHeader",
      33639248: "CentralDirectoryHeader",
      101010256: "EndOfCentralDirectory",
    },
  },
  types: {
    LocalFileHeaderBody: {
      doc: "PK\x03\x04 Local File Header + payload",
      fields: [
        { name: "versionNeeded", type: "u16le" },
        { name: "flags", type: "u16le" },
        { name: "compressionMethod", type: "u16le", enum: "CompressionMethod" },
        { name: "modTime", type: "u16le" },
        { name: "modDate", type: "u16le" },
        { name: "crc32", type: "u32le" },
        { name: "compressedSize", type: "u32le" },
        { name: "uncompressedSize", type: "u32le" },
        { name: "fileNameLength", type: "u16le" },
        { name: "extraFieldLength", type: "u16le" },
        { name: "fileName", type: "utf8", size: "fileNameLength" },
        { name: "extraField", type: "bytes", size: "extraFieldLength" },
        { name: "payload", type: "bytes", size: "compressedSize" },
      ],
    },
    CentralDirectoryHeaderBody: {
      doc: "PK\x01\x02 Central Directory File Header",
      fields: [
        { name: "versionMadeBy", type: "u16le" },
        { name: "versionNeeded", type: "u16le" },
        { name: "flags", type: "u16le" },
        { name: "compressionMethod", type: "u16le", enum: "CompressionMethod" },
        { name: "modTime", type: "u16le" },
        { name: "modDate", type: "u16le" },
        { name: "crc32", type: "u32le" },
        { name: "compressedSize", type: "u32le" },
        { name: "uncompressedSize", type: "u32le" },
        { name: "fileNameLength", type: "u16le" },
        { name: "extraFieldLength", type: "u16le" },
        { name: "commentLength", type: "u16le" },
        { name: "diskNumberStart", type: "u16le" },
        { name: "internalAttrs", type: "u16le" },
        { name: "externalAttrs", type: "u32le" },
        { name: "localHeaderOffset", type: "u32le" },
        { name: "fileName", type: "utf8", size: "fileNameLength" },
        { name: "extraField", type: "bytes", size: "extraFieldLength" },
        { name: "comment", type: "utf8", size: "commentLength" },
      ],
    },
    EndOfCentralDirectoryBody: {
      doc: "PK\x05\x06 End of Central Directory Record",
      fields: [
        { name: "diskNumber", type: "u16le" },
        { name: "cdStartDisk", type: "u16le" },
        { name: "cdEntriesOnDisk", type: "u16le" },
        { name: "cdEntriesTotal", type: "u16le" },
        { name: "cdSize", type: "u32le" },
        { name: "cdOffset", type: "u32le" },
        { name: "commentLength", type: "u16le" },
        { name: "comment", type: "utf8", size: "commentLength" },
      ],
    },
    ZipRecord: {
      fields: [
        { name: "signature", type: "u32le", enum: "RecordSignature" },
        {
          name: "body",
          type: "switch",
          on: "signature",
          cases: {
            "67324752": "LocalFileHeaderBody",
            "33639248": "CentralDirectoryHeaderBody",
            "101010256": "EndOfCentralDirectoryBody",
          },
          default: { type: "bytes", size: "_remaining" },
        },
      ],
    },
  },
  fields: [
    { name: "records", type: "ZipRecord", repeat: "eos" },
  ],
};

export const SQLITE3_SPEC = {
  id: "sqlite3",
  name: "SQLite 3 Database Header",
  endian: "be",
  extensions: [".sqlite", ".sqlite3", ".db"],
  description: "Full 100-byte SQLite 3 file format header (page size, WAL/legacy versions, change counter, page count, text encoding, schema & user versions, application ID).",
  magic: { offset: 0, bytes: "SQLite format 3\0" },
  enums: {
    FormatVersion: { 1: "Legacy", 2: "WAL" },
    TextEncoding: { 1: "UTF-8", 2: "UTF-16le", 3: "UTF-16be" },
  },
  types: {
    Sqlite3Header: {
      doc: "100-byte SQLite 3 database header",
      fields: [
        { name: "magic", type: "magic", expected: "SQLite format 3\0", doc: "16-byte SQLite magic header" },
        { name: "pageSize", type: "u16be", doc: "Database page size in bytes (1 means 65536)" },
        { name: "writeVersion", type: "u8", enum: "FormatVersion" },
        { name: "readVersion", type: "u8", enum: "FormatVersion" },
        { name: "reservedSpace", type: "u8", doc: "Bytes of unused reserved space at end of each page" },
        { name: "maxEmbeddedPayloadFraction", type: "u8", doc: "Must be 64" },
        { name: "minEmbeddedPayloadFraction", type: "u8", doc: "Must be 32" },
        { name: "leafPayloadFraction", type: "u8", doc: "Must be 32" },
        { name: "fileChangeCounter", type: "u32be" },
        { name: "databaseSizePages", type: "u32be", doc: "Size of database file in pages" },
        { name: "firstFreelistTrunkPage", type: "u32be" },
        { name: "totalFreelistPages", type: "u32be" },
        { name: "schemaCookie", type: "u32be" },
        { name: "schemaFormatNumber", type: "u32be", doc: "Supported values: 1, 2, 3, or 4" },
        { name: "defaultPageCacheSize", type: "u32be" },
        { name: "largestRootBtreePage", type: "u32be" },
        { name: "textEncoding", type: "u32be", enum: "TextEncoding" },
        { name: "userVersion", type: "u32be", doc: "PRAGMA user_version" },
        { name: "incrementalVacuumMode", type: "u32be" },
        { name: "applicationId", type: "u32be", doc: "PRAGMA application_id" },
        { name: "reserved", type: "bytes", size: 20, doc: "Reserved for expansion (must be zero)" },
        { name: "versionValidFor", type: "u32be" },
        { name: "sqliteVersionNumber", type: "u32be", doc: "SQLITE_VERSION_NUMBER (e.g. 3046000 = 3.46.0)" },
      ],
    },
  },
  fields: [
    { name: "header", type: "Sqlite3Header" },
    { name: "databaseBody", type: "bytes", size: "_remaining", if: "_remaining > 0", doc: "Remaining B-tree page data" },
  ],
};

export const BUILTIN_FORMATS = {
  png: PNG_SPEC,
  elf64: ELF64_SPEC,
  wav: WAV_SPEC,
  zip: ZIP_SPEC,
  sqlite3: SQLITE3_SPEC,
};

function matchesAt(bytes, offset, expected) {
  const exp = toExpectedBytes(expected);
  if (offset + exp.length > bytes.length) return false;
  for (let i = 0; i < exp.length; i++) {
    if (bytes[offset + i] !== exp[i]) return false;
  }
  return true;
}

export function detectFormat(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  for (const spec of Object.values(BUILTIN_FORMATS)) {
    if (!spec.magic) continue;
    if (!matchesAt(bytes, spec.magic.offset ?? 0, spec.magic.bytes)) continue;
    if (spec.magic.extra && !matchesAt(bytes, spec.magic.extra.offset, spec.magic.extra.bytes)) {
      continue;
    }
    return spec.id;
  }
  return null;
}

export function resolveFormat(formatIdOrPath, buffer) {
  if (!formatIdOrPath || formatIdOrPath === "auto") {
    const detected = detectFormat(buffer);
    if (!detected) {
      throw new Error("Could not auto-detect binary format from magic bytes. Specify --format <id|spec.json>.");
    }
    return BUILTIN_FORMATS[detected];
  }
  if (Object.prototype.hasOwnProperty.call(BUILTIN_FORMATS, formatIdOrPath)) {
    return BUILTIN_FORMATS[formatIdOrPath];
  }
  const raw = readFileSync(formatIdOrPath, "utf8");
  return JSON.parse(raw);
}

export function listFormats() {
  return Object.values(BUILTIN_FORMATS).map((s) => ({
    id: s.id,
    name: s.name,
    endian: s.endian,
    extensions: s.extensions,
    description: s.description,
  }));
}
