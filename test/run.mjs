import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import {
  BinaryReader,
  BinaryParseError,
  crc32,
  dissect,
  evaluateExpr,
  findNodeAtOffset,
  BUILTIN_FORMATS,
  detectFormat,
  diffBinaries,
  formatDiffReport,
  generateCode,
  startWorkbench,
  renderWorkbenchHtml,
  buildSamplePng,
  buildSampleElf64,
  buildSampleWav,
  buildSampleZip,
  buildSampleSqlite3,
} from "../src/index.mjs";

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err instanceof Error ? err.stack : String(err)}`);
  }
}

function assertByteRangeInvariants(node, byteLength) {
  assert.ok(node.startOffset >= 0, `startOffset >= 0 for ${node.path}`);
  assert.ok(node.endOffset >= node.startOffset, `endOffset >= startOffset for ${node.path}`);
  assert.ok(node.endOffset <= byteLength, `endOffset (${node.endOffset}) <= byteLength (${byteLength}) for ${node.path}`);
  assert.equal(node.size, node.endOffset - node.startOffset, `size matches range for ${node.path}`);
  if (node.children) {
    for (const child of node.children) assertByteRangeInvariants(child, byteLength);
  }
}

console.log("\nbinary-struct-lab test suite\n");

await test("1. BinaryReader primitives, endianness, bitfields, cstr, magic, subReader, and zlib inflate", () => {
  const buf = Buffer.alloc(64);
  let o = 0;
  buf.writeUInt8(0xab, o); o += 1;
  buf.writeInt8(-42, o); o += 1;
  buf.writeUInt16LE(0x1234, o); o += 2;
  buf.writeUInt16BE(0x5678, o); o += 2;
  buf.writeInt16LE(-1234, o); o += 2;
  buf.writeUInt32LE(0xdeadbeef, o); o += 4;
  buf.writeUInt32BE(0xcafebabe, o); o += 4;
  buf.writeBigUInt64LE(0x0102030405060708n, o); o += 8;
  buf.writeFloatLE(3.5, o); o += 4;
  buf.writeDoubleBE(123.25, o); o += 8;
  // Bitfields: 0b101_11001_0110_1010 -> 0xB9, 0x6A
  buf[o++] = 0b10111001;
  buf[o++] = 0b01101010;
  // Null-terminated cstr
  buf.write("hello\0", o, "ascii"); o += 6;
  // Magic
  buf.write("BSL!", o, "ascii"); o += 4;

  const r = new BinaryReader(buf.subarray(0, o));
  assert.equal(r.u8(), 0xab);
  assert.equal(r.i8(), -42);
  assert.equal(r.u16le(), 0x1234);
  assert.equal(r.u16be(), 0x5678);
  assert.equal(r.i16le(), -1234);
  assert.equal(r.u32le(), 0xdeadbeef);
  assert.equal(r.u32be(), 0xcafebabe);
  assert.equal(r.u64le(), 0x0102030405060708n);
  assert.equal(r.f32le(), 3.5);
  assert.equal(r.f64be(), 123.25);

  assert.equal(r.bits(3), 0b101);
  assert.equal(r.bits(5), 0b11001);
  assert.equal(r.bits(4), 0b0110);
  assert.equal(r.bits(4), 0b1010);

  assert.equal(r.cstr(), "hello");
  const sub = r.subReader(4);
  assert.equal(sub.globalTell(), o - 4);
  sub.magic("BSL!");
  assert.equal(sub.globalTell(), o);

  // Magic mismatch throws BinaryParseError
  const bad = new BinaryReader(Buffer.from("NOPE"));
  assert.throws(() => bad.magic("BSL!"), BinaryParseError);

  // Zlib inflate sub-reader
  const compressed = deflateSync(Buffer.from("inflated-payload", "utf8"));
  const zr = new BinaryReader(compressed);
  const inner = zr.inflateSubReader(compressed.length, "zlib");
  assert.equal(inner.utf8(inner.length), "inflated-payload");
});

await test("2. Safe expression engine (precedence, hex, ternary, members, builtins, no prototype access)", () => {
  const scope = { a: 10, b: 3, header: { shoff: 120n, shnum: 2 }, tag: "IHDR" };
  assert.equal(evaluateExpr("a + b * 2", scope), 16);
  assert.equal(evaluateExpr("(a + b) * 2", scope), 26);
  assert.equal(evaluateExpr("0x10 + 4", scope), 20);
  assert.equal(evaluateExpr("header.shoff == 120 && header.shnum > 1", scope), true);
  assert.equal(evaluateExpr('tag == "IHDR" ? 1 : 0', scope), 1);
  assert.equal(evaluateExpr("max(a, 42) - min(b, 5)", scope), 39);
  assert.equal(evaluateExpr("header.__proto__", scope), undefined);
  assert.equal(evaluateExpr("header.constructor", scope), undefined);
});

await test("3. Magic-byte auto-detection across all 5 built-in formats", () => {
  assert.equal(detectFormat(buildSamplePng()), "png");
  assert.equal(detectFormat(buildSampleElf64()), "elf64");
  assert.equal(detectFormat(buildSampleWav()), "wav");
  assert.equal(detectFormat(buildSampleZip()), "zip");
  assert.equal(detectFormat(buildSampleSqlite3()), "sqlite3");
  assert.equal(detectFormat(Buffer.from([0x00, 0x01, 0x02, 0x03])), null);
});

await test("4. PNG dissection, byte-offset AST invariants, and CRC32 pass/fail verification", () => {
  const png = buildSamplePng({ width: 24, height: 12, colorType: 6, text: "test-png" });
  const res = dissect(png, BUILTIN_FORMATS.png);
  assertByteRangeInvariants(res.ast, png.length);
  assert.equal(res.warnings.length, 0);
  assert.equal(res.value.chunks.length, 4);
  assert.equal(res.value.chunks[0].type, "IHDR");
  assert.equal(res.value.chunks[0].data.width, 24);
  assert.equal(res.value.chunks[0].data.height, 12);
  assert.equal(res.value.chunks[1].type, "tEXt");
  assert.equal(res.value.chunks[1].data.keyword, "Software");
  assert.equal(res.value.chunks[1].data.text, "test-png");
  assert.equal(res.value.chunks[3].type, "IEND");

  // Verify exact byte-to-AST lookup for IHDR width at bytes 16..20
  const widthNode = findNodeAtOffset(res.ast, 16);
  assert.equal(widthNode.path, "chunks[0].data.width");
  assert.equal(widthNode.startOffset, 16);
  assert.equal(widthNode.endOffset, 20);

  // Verify all CRC32 nodes passed
  const crcNodes = res.flatLeaves.filter((n) => n.name === "crc");
  assert.equal(crcNodes.length, 4);
  assert.ok(crcNodes.every((n) => n.verified && n.verified.ok));

  // Corrupt 1 byte of IHDR CRC and confirm CRC32 mismatch is detected
  const corrupted = Buffer.from(png);
  corrupted[crcNodes[0].startOffset] ^= 0xff;
  const badRes = dissect(corrupted, BUILTIN_FORMATS.png);
  assert.equal(badRes.warnings.length, 1);
  assert.match(badRes.warnings[0], /CRC32 mismatch/);
});

await test("5. ELF64 dissection (both Little-Endian x86_64 and Big-Endian AArch64 dynamic endianness)", () => {
  const elfLe = buildSampleElf64({ entry: 0x401234n, machine: 62, endian: "le" });
  const resLe = dissect(elfLe, BUILTIN_FORMATS.elf64);
  assertByteRangeInvariants(resLe.ast, elfLe.length);
  assert.equal(resLe.value.ident.class, 2);
  assert.equal(resLe.value.header.machine, 62);
  assert.equal(resLe.value.header.entry, 0x401234n);
  assert.equal(resLe.value.programHeaders.length, 1);
  assert.equal(resLe.value.sectionHeaders.length, 2);
  assert.equal(resLe.value.sectionHeaders[1].sh_type, 1);

  const elfBe = buildSampleElf64({ entry: 0x80001000n, machine: 183, endian: "be" });
  const resBe = dissect(elfBe, BUILTIN_FORMATS.elf64);
  assertByteRangeInvariants(resBe.ast, elfBe.length);
  assert.equal(resBe.value.ident.data, 2);
  assert.equal(resBe.value.header.machine, 183);
  assert.equal(resBe.value.header.entry, 0x80001000n);
});

await test("6. WAV, ZIP, and SQLite3 full dissection and byte-offset invariants", () => {
  const wav = buildSampleWav({ channels: 2, sampleRate: 48000, bitsPerSample: 16 });
  const wavRes = dissect(wav, BUILTIN_FORMATS.wav);
  assertByteRangeInvariants(wavRes.ast, wav.length);
  assert.equal(wavRes.value.chunks[0].id, "fmt ");
  assert.equal(wavRes.value.chunks[0].body.audioFormat, 1);
  assert.equal(wavRes.value.chunks[0].body.channels, 2);
  assert.equal(wavRes.value.chunks[0].body.sampleRate, 48000);
  assert.equal(wavRes.value.chunks[1].id, "data");

  const zip = buildSampleZip({ fileName: "notes/readme.txt", content: "zip-payload-ok" });
  const zipRes = dissect(zip, BUILTIN_FORMATS.zip);
  assertByteRangeInvariants(zipRes.ast, zip.length);
  assert.equal(zipRes.value.records.length, 3);
  assert.equal(zipRes.value.records[0].body.fileName, "notes/readme.txt");
  assert.equal(zipRes.value.records[0].body.crc32, crc32(Buffer.from("zip-payload-ok")));
  assert.equal(zipRes.value.records[2].body.cdEntriesTotal, 1);

  const sq = buildSampleSqlite3({ pageSize: 4096, databaseSizePages: 2, userVersion: 3, textEncoding: 1 });
  const sqRes = dissect(sq, BUILTIN_FORMATS.sqlite3);
  assertByteRangeInvariants(sqRes.ast, sq.length);
  assert.equal(sqRes.value.header.pageSize, 4096);
  assert.equal(sqRes.value.header.databaseSizePages, 2);
  assert.equal(sqRes.value.header.userVersion, 3);
  assert.equal(sqRes.value.header.sqliteVersionNumber, 3046000);
});

await test("7. Custom declarative spec with bitfields, conditional 'if', and expression repeat", () => {
  const customSpec = {
    id: "packet",
    endian: "be",
    fields: [
      { name: "version", type: "bits", bits: 4 },
      { name: "hasFlags", type: "bits", bits: 1 },
      { name: "count", type: "bits", bits: 3 },
      { name: "flags", type: "u8", if: "hasFlags == 1" },
      { name: "items", type: "u16be", repeat: "count" },
    ],
  };
  // version=2 (0010), hasFlags=1 (1), count=3 (011) -> 0b00101011 = 0x2B
  const pkt = Buffer.from([0x2b, 0xff, 0x00, 0x0a, 0x00, 0x14, 0x00, 0x1e]);
  const res = dissect(pkt, customSpec);
  assertByteRangeInvariants(res.ast, pkt.length);
  assert.equal(res.value.version, 2);
  assert.equal(res.value.hasFlags, 1);
  assert.equal(res.value.count, 3);
  assert.equal(res.value.flags, 0xff);
  assert.deepEqual(res.value.items, [10, 20, 30]);
});

await test("8. Semantic Field-Level Binary Diff (PNG & SQLite3 changes + identical check)", () => {
  const pngA = buildSamplePng({ width: 16, height: 16, text: "v1" });
  const pngB = buildSamplePng({ width: 32, height: 16, text: "v2" });
  const pngDiff = diffBinaries(pngA, pngB, BUILTIN_FORMATS.png);
  assert.equal(pngDiff.identical, false);
  const widthChange = pngDiff.changes.find((c) => c.path === "chunks[0].data.width");
  assert.ok(widthChange, "Expected chunks[0].data.width change");
  assert.equal(widthChange.before, 16);
  assert.equal(widthChange.after, 32);
  assert.deepEqual(widthChange.offsetA, [16, 20]);

  const textChange = pngDiff.changes.find((c) => c.path === "chunks[1].data.text");
  assert.ok(textChange, "Expected chunks[1].data.text change");
  assert.equal(textChange.before, "v1");
  assert.equal(textChange.after, "v2");

  const sqA = buildSampleSqlite3({ databaseSizePages: 2, userVersion: 3 });
  const sqB = buildSampleSqlite3({ databaseSizePages: 5, userVersion: 9 });
  const sqDiff = diffBinaries(sqA, sqB, BUILTIN_FORMATS.sqlite3);
  assert.equal(sqDiff.stats.changed, 2);
  const report = formatDiffReport(sqDiff);
  assert.match(report, /header.databaseSizePages: 2 -> 5/);
  assert.match(report, /header.userVersion: 3 -> 9/);

  const sameDiff = diffBinaries(sqA, sqA, BUILTIN_FORMATS.sqlite3);
  assert.equal(sameDiff.identical, true);
  assert.equal(sameDiff.changes.length, 0);
});

await test("9. Multi-language Codegen: execute generated Python 3 parsers on real PNG, WAV, and SQLite3 binaries", () => {
  const dir = mkdtempSync(join(tmpdir(), "bsl-py-"));
  try {
    // SQLite3
    const sqBin = join(dir, "sample.sqlite3");
    const sqPy = join(dir, "parse_sqlite3.py");
    writeFileSync(sqBin, buildSampleSqlite3({ pageSize: 8192, databaseSizePages: 12, userVersion: 7 }));
    writeFileSync(sqPy, generateCode(BUILTIN_FORMATS.sqlite3, "py"));
    const sqOut = JSON.parse(execFileSync("python3", [sqPy, sqBin], { encoding: "utf8" }));
    assert.equal(sqOut.header.page_size, 8192);
    assert.equal(sqOut.header.database_size_pages, 12);
    assert.equal(sqOut.header.user_version, 7);

    // PNG
    const pngBin = join(dir, "sample.png");
    const pngPy = join(dir, "parse_png.py");
    writeFileSync(pngBin, buildSamplePng({ width: 48, height: 24, text: "py-codegen" }));
    writeFileSync(pngPy, generateCode(BUILTIN_FORMATS.png, "py"));
    const pngOut = JSON.parse(execFileSync("python3", [pngPy, pngBin], { encoding: "utf8" }));
    assert.equal(pngOut.chunks[0].type, "IHDR");
    assert.equal(pngOut.chunks[0].data.width, 48);
    assert.equal(pngOut.chunks[0].data.height, 24);
    assert.equal(pngOut.chunks[1].data.text, "py-codegen");

    // WAV
    const wavBin = join(dir, "sample.wav");
    const wavPy = join(dir, "parse_wav.py");
    writeFileSync(wavBin, buildSampleWav({ channels: 1, sampleRate: 22050, bitsPerSample: 16 }));
    writeFileSync(wavPy, generateCode(BUILTIN_FORMATS.wav, "py"));
    const wavOut = JSON.parse(execFileSync("python3", [wavPy, wavBin], { encoding: "utf8" }));
    assert.equal(wavOut.chunks[0].body.channels, 1);
    assert.equal(wavOut.chunks[0].body.sample_rate, 22050);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("10. Multi-language Codegen: execute generated TypeScript parser & compile/run generated C11 parser", () => {
  const dir = mkdtempSync(join(tmpdir(), "bsl-tsc-"));
  try {
    // Verify TypeScript generation for all 5 formats
    for (const id of Object.keys(BUILTIN_FORMATS)) {
      const ts = generateCode(BUILTIN_FORMATS[id], "ts");
      assert.ok(ts.includes("export class BinaryCursor"), `TS codegen for ${id}`);
      assert.ok(ts.includes("export function parse"), `TS parse fn for ${id}`);
    }

    // Execute generated TypeScript parser directly via Node (Node 22.6+/24 native TS stripping)
    const sqTsPath = join(dir, "sqlite3_parser.ts");
    const sqBinPath = join(dir, "sample.sqlite3");
    writeFileSync(sqTsPath, generateCode(BUILTIN_FORMATS.sqlite3, "ts"));
    writeFileSync(sqBinPath, buildSampleSqlite3({ pageSize: 4096, databaseSizePages: 9, userVersion: 42 }));
    const runnerPath = join(dir, "run_ts.mjs");
    writeFileSync(
      runnerPath,
      `import { readFileSync } from "node:fs";
import { parseSqlite3 } from "./sqlite3_parser.ts";
const parsed = parseSqlite3(readFileSync(${JSON.stringify(sqBinPath)}));
console.log(JSON.stringify({ pageSize: parsed.header.pageSize, pages: parsed.header.databaseSizePages, userVersion: parsed.header.userVersion }));
`
    );
    const tsOut = JSON.parse(execFileSync(process.execPath, [runnerPath], { encoding: "utf8" }));
    assert.equal(tsOut.pageSize, 4096);
    assert.equal(tsOut.pages, 9);
    assert.equal(tsOut.userVersion, 42);

    // Compile and run generated C11 header if cc is available
    const cHeader = generateCode(BUILTIN_FORMATS.sqlite3, "c");
    assert.ok(cHeader.includes("bsl_parse_sqlite3_buffer"));
    let hasCc = false;
    try {
      execFileSync("cc", ["--version"], { stdio: "ignore" });
      hasCc = true;
    } catch (_) {}

    if (hasCc) {
      const hdrPath = join(dir, "sqlite3_parser.h");
      const mainPath = join(dir, "main.c");
      const binOut = join(dir, "test_c_parser");
      writeFileSync(hdrPath, cHeader);
      writeFileSync(
        mainPath,
        `#include <stdio.h>
#include <stdlib.h>
#include "sqlite3_parser.h"
int main(int argc, char **argv) {
    (void)argc;
    FILE *f = fopen(argv[1], "rb");
    if (!f) return 1;
    uint8_t buf[256];
    size_t n = fread(buf, 1, sizeof(buf), f);
    fclose(f);
    BslSqlite3 out;
    int rc = bsl_parse_sqlite3_buffer(buf, n, &out);
    if (rc != 0) return 2;
    printf("%u,%u,%u", out.header.page_size, out.header.database_size_pages, out.header.user_version);
    return 0;
}
`
      );
      execFileSync("cc", ["-std=c11", "-Wall", "-Wextra", "-Werror", mainPath, "-o", binOut]);
      const cStdout = execFileSync(binOut, [sqBinPath], { encoding: "utf8" }).trim();
      assert.equal(cStdout, "4096,9,42");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("11. CLI commands (formats, inspect --json, diff, codegen --out, --version)", () => {
  const dir = mkdtempSync(join(tmpdir(), "bsl-cli-"));
  const cli = join(process.cwd(), "bin/bstruct.mjs");
  try {
    const ver = execFileSync(process.execPath, [cli, "--version"], { encoding: "utf8" }).trim();
    assert.equal(ver, "1.1.0");

    const fmts = JSON.parse(execFileSync(process.execPath, [cli, "formats", "--json"], { encoding: "utf8" }));
    assert.equal(fmts.length, 5);

    const fA = join(dir, "a.png");
    const fB = join(dir, "b.png");
    writeFileSync(fA, buildSamplePng({ width: 16, height: 16 }));
    writeFileSync(fB, buildSamplePng({ width: 64, height: 16 }));

    const insp = JSON.parse(execFileSync(process.execPath, [cli, "inspect", fA, "--json"], { encoding: "utf8" }));
    assert.equal(insp.format, "png");
    assert.equal(insp.ast.children[1].children[0].children[2].children[0].value, 16);

    const diffOut = execFileSync(process.execPath, [cli, "diff", fA, fB], { encoding: "utf8" });
    assert.ok(diffOut.includes("chunks[0].data.width: 16 -> 64"));

    const cgFile = join(dir, "wav_parser.py");
    execFileSync(process.execPath, [cli, "codegen", "wav", "--lang", "py", "--out", cgFile], { encoding: "utf8" });
    const cgText = execFileSync(process.execPath, [cli, "codegen", "wav", "--lang", "c"], { encoding: "utf8" });
    assert.ok(cgText.includes("BSL_WAV_H"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("12. Interactive Workbench HTTP API & inline <script> syntax verification via new Function", async () => {
  // Syntax-verify every inline <script> block
  const html = renderWorkbenchHtml();
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length >= 1, "Expected at least one inline <script> block");
  for (const match of scripts) {
    new Function(match[1]); // throws SyntaxError if invalid
  }

  // Start workbench on ephemeral port 0 and test all endpoints
  const wb = await startWorkbench({ port: 0 });
  try {
    const homeRes = await fetch(wb.url + "/");
    assert.equal(homeRes.status, 200);
    const homeText = await homeRes.text();
    assert.ok(homeText.includes("binary-struct-lab"));

    const fmtsRes = await fetch(wb.url + "/api/formats");
    assert.equal(fmtsRes.status, 200);
    const fmtsJson = await fmtsRes.json();
    assert.equal(fmtsJson.formats.length, 5);

    const sampleRes = await fetch(wb.url + "/api/sample/png");
    assert.equal(sampleRes.status, 200);
    const sampleJson = await sampleRes.json();

    const dissectRes = await fetch(wb.url + "/api/dissect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bytesBase64: sampleJson.bytesBase64, formatId: "auto" }),
    });
    assert.equal(dissectRes.status, 200);
    const dissectJson = await dissectRes.json();
    assert.equal(dissectJson.format, "png");
    assert.ok(dissectJson.flatLeaves.length > 10);

    const cgRes = await fetch(wb.url + "/api/codegen", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ formatId: "elf64", lang: "ts" }),
    });
    assert.equal(cgRes.status, 200);
    const cgJson = await cgRes.json();
    assert.ok(cgJson.code.includes("export function parseElf64"));
  } finally {
    await wb.close();
  }
});

console.log(`\nResults: ${passed} passed, ${failed} failed (total ${passed + failed})\n`);
if (failed > 0) process.exit(1);
