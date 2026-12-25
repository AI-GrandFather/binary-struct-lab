# binary-struct-lab

[![CI](https://github.com/AI-GrandFather/binary-struct-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/AI-GrandFather/binary-struct-lab/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-blue)](./package.json)
[![npm](https://img.shields.io/npm/v/binary-struct-lab)](https://www.npmjs.com/package/binary-struct-lab)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](./LICENSE)

Zero-dependency declarative binary file-format reverse-engineering workbench, interactive Hex-to-AST dissector, semantic field-level binary diff engine, and multi-language parser code generator (**TypeScript**, **Python 3**, and **C11**).

- **Zero npm dependencies** — pure ESM Node.js (20+), built-in `node:http` & `node:zlib` only
- **Exact byte-offset AST** — every parsed scalar, bitfield, string, struct, and array carries its exact `[startOffset, endOffset]` in the source binary
- **Safe expression engine** — recursive-descent parser/evaluator (no `eval()`, no `Function()`) supporting arithmetic, bitwise ops, ternaries, member paths, and dynamic endianness
- **5 production-grade built-in formats** — PNG (with IEEE CRC32 verification), ELF64 (LE & BE + program/section header tables), RIFF/WAVE, ZIP (LFH + Central Directory + EOCD), and SQLite 3 (full 100-byte header)
- **Semantic field-level binary diff** — compare two binaries by parsed struct fields instead of raw byte noise
- **Multi-language parser codegen** — emit standalone, zero-dependency parsers in **TypeScript**, **Python 3**, or **C11**
- **Zero-CDN local web workbench** — color-coded Hex/ASCII dump synchronized bidirectionally with an interactive AST tree, live JSON spec editor, and codegen preview

---

![Terminal demo of binary-struct-lab](docs/demo.svg)

Run it without cloning or installing (Node.js 20 or newer):

```bash
npx binary-struct-lab inspect marble.png
```

[What changed in the latest version](CHANGELOG.md)

## Quick Start

```bash
git clone https://github.com/AI-GrandFather/binary-struct-lab.git
cd binary-struct-lab
npm test
```

Run the CLI directly (or link globally with `npm link`):

```bash
# List built-in formats
node bin/bstruct.mjs formats

# Auto-detect and dissect any binary into a byte-offset-annotated AST
node bin/bstruct.mjs inspect image.png
node bin/bstruct.mjs inspect app.sqlite3 --json

# Semantic field-level binary diff
node bin/bstruct.mjs diff v1.png v2.png

# Generate standalone zero-dependency parsers
node bin/bstruct.mjs codegen png --lang ts --out png_parser.ts
node bin/bstruct.mjs codegen sqlite3 --lang py --out sqlite3_parser.py
node bin/bstruct.mjs codegen sqlite3 --lang c --out sqlite3_parser.h

# Launch the interactive Hex-to-AST web workbench (http://127.0.0.1:3892)
node bin/bstruct.mjs workbench
node bin/bstruct.mjs workbench sample.png --port 3892
```

---

## Semantic Binary Diff Example

Instead of staring at raw hex diffs when a header changes and shifts downstream offsets or checksums:

```text
Semantic Binary Diff [sqlite3] (v1.db: 100B vs v2.db: 100B)
  Summary: 2 changed, 0 added, 0 removed (21 unchanged)

  ~ header.databaseSizePages: 2 -> 5  (@v1.db 0x1c..0x20, @v2.db 0x1c..0x20)
  ~ header.userVersion: 3 -> 9  (@v1.db 0x3c..0x40, @v2.db 0x3c..0x40)
```

---

## Built-In Binary Formats

| Format | Auto-Detect Magic | Highlights |
| :--- | :--- | :--- |
| `png` | `89 50 4E 47 0D 0A 1A 0A` | Full chunk loop (`IHDR`, `PLTE`, `tEXt`, `pHYs`, `IDAT`, `IEND`) + live IEEE CRC32 check |
| `elf64` | `7F 45 4C 46 02` | Dynamic LE/BE endianness from `e_ident.data`, program headers, section header table |
| `wav` | `RIFF` ... `WAVE` | `fmt `, `fact`, `data` chunks + RIFF odd-size word-alignment padding |
| `zip` | `50 4B 03 04` | Local File Headers, Central Directory File Headers, End of Central Directory |
| `sqlite3` | `SQLite format 3\0` | Full 100-byte header (page size, WAL/Legacy, change counter, text encoding, user version, app ID) |

---

## Declarative Spec Format

Define any custom binary format in plain JSON and pass it to `inspect`, `diff`, `codegen`, or the live workbench Spec Editor:

```json
{
  "id": "packet",
  "endian": "be",
  "fields": [
    { "name": "version", "type": "bits", "bits": 4 },
    { "name": "hasFlags", "type": "bits", "bits": 1 },
    { "name": "count", "type": "bits", "bits": 3 },
    { "name": "flags", "type": "u8", "if": "hasFlags == 1" },
    { "name": "items", "type": "u16be", "repeat": "count" }
  ]
}
```

Supported primitives & features:
- Integers & floats: `u8`, `i8`, `u16le/be`, `i16le/be`, `u32le/be`, `i32le/be`, `u64le/be`, `i64le/be` (BigInt), `f32le/be`, `f64le/be`
- Bitfields: `bits` (1..53 bits across byte boundaries)
- Strings & buffers: `ascii`, `utf8`, `cstr` (null-terminated), `bytes`, `magic`
- Control flow: `if`, `repeat` (`"eos"`, expression count, or `{ until }`), `switch` tag dispatch, `size` sub-slices, `seek` / `restore`, `inflate` (`"zlib"` / `"raw"`), dynamic `endianExpr`, `enum` maps, and `verify` (`crc32`)

---

## Programmatic API

```js
import { readFileSync } from "node:fs";
import { dissect, detectFormat, BUILTIN_FORMATS, diffBinaries, generateCode } from "binary-struct-lab";

const buf = readFileSync("example.png");
const fmt = detectFormat(buf); // "png"
const result = dissect(buf, BUILTIN_FORMATS[fmt]);

console.log(result.value.chunks[0].data); // { width, height, bitDepth, colorType, ... }
console.log(result.flatLeaves[0]);        // { path, type, startOffset, endOffset, display }

const pyParser = generateCode(BUILTIN_FORMATS.png, "py");
```

---

## Project Structure

```text
binary-struct-lab/
├── bin/
│   └── bstruct.mjs          # CLI (inspect, diff, codegen, formats, workbench)
├── src/
│   ├── reader.mjs           # Zero-dependency BinaryReader, bitfields, CRC32, zlib sub-streams
│   ├── engine.mjs           # Safe expression parser + byte-offset-annotated AST dissector
│   ├── formats.mjs          # 5 built-in format specs (PNG, ELF64, WAV, ZIP, SQLite3) + auto-detect
│   ├── diff.mjs             # Semantic field-level binary diff engine
│   ├── codegen.mjs          # Standalone TypeScript, Python 3, and C11 parser generator
│   ├── samples.mjs          # Programmatic valid binary builders for all 5 formats
│   ├── workbench.mjs        # Zero-CDN local interactive Hex-to-AST web workbench
│   └── index.mjs            # Public ESM exports
├── test/
│   └── run.mjs              # End-to-end test suite (dissector, diff, executed TS/Py/C codegen, CLI, HTTP)
└── .github/workflows/ci.yml # GitHub Actions CI
```

---

## License

MIT © 2026 [Mian Muhammad Athar](https://atharbuilds.com)
