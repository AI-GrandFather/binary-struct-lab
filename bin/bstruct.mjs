#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dissect, serializeAst } from "../src/engine.mjs";
import { BUILTIN_FORMATS, listFormats, resolveFormat } from "../src/formats.mjs";
import { diffBinaries, formatDiffReport } from "../src/diff.mjs";
import { generateCode } from "../src/codegen.mjs";
import { startWorkbench } from "../src/workbench.mjs";

const VERSION = "1.0.0";

function printHelp() {
  console.log(`binary-struct-lab (bstruct) v${VERSION}
Declarative Binary File-Format Reverse-Engineering Workbench & Parser Codegen

Usage:
  bstruct inspect <file> [--format auto|png|elf64|wav|zip|sqlite3|<spec.json>] [--json]
  bstruct diff <a.bin> <b.bin> [--format auto|<id|spec.json>] [--json]
  bstruct codegen <format-or-spec.json> --lang ts|py|c [--out <file>]
  bstruct formats [--json]
  bstruct workbench [<file>] [--format auto|<id>] [--port 3892]
  bstruct --help | --version
`);
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function formatAstTree(node, indent = "") {
  const range = `[0x${node.startOffset.toString(16)}..0x${node.endOffset.toString(16)}]`;
  const lines = [`${indent}${node.name} (${node.type}): ${node.display}  ${range}`];
  if (node.children) {
    for (const child of node.children) {
      lines.push(formatAstTree(child, indent + "  "));
    }
  }
  return lines.join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }
  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }

  const cmd = args[0];
  const { positional, flags } = parseFlags(args.slice(1));

  if (cmd === "formats") {
    const fmts = listFormats();
    if (flags.json) {
      console.log(JSON.stringify(fmts, null, 2));
      return;
    }
    console.log("Built-in binary format specifications:\n");
    for (const f of fmts) {
      console.log(`  ${f.id.padEnd(10)} ${f.name} (endian: ${f.endian}, ext: ${f.extensions.join(", ")})`);
      console.log(`             ${f.description}`);
    }
    return;
  }

  if (cmd === "inspect") {
    const filePath = positional[0];
    if (!filePath) {
      console.error("Error: inspect requires <file>");
      process.exitCode = 1;
      return;
    }
    const buf = readFileSync(filePath);
    const spec = resolveFormat(flags.format || "auto", buf);
    const result = dissect(buf, spec);
    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            format: result.format,
            formatName: result.formatName,
            byteLength: result.byteLength,
            bytesConsumed: result.bytesConsumed,
            warnings: result.warnings,
            ast: serializeAst(result.ast),
          },
          null,
          2
        )
      );
      return;
    }
    console.log(`File: ${filePath} (${result.byteLength} bytes) | Format: ${result.formatName} [${result.format}]`);
    if (result.warnings.length > 0) {
      console.log(`Warnings: ${result.warnings.join("; ")}`);
    }
    console.log("");
    console.log(formatAstTree(result.ast));
    return;
  }

  if (cmd === "diff") {
    const [fileA, fileB] = positional;
    if (!fileA || !fileB) {
      console.error("Error: diff requires <a.bin> <b.bin>");
      process.exitCode = 1;
      return;
    }
    const bufA = readFileSync(fileA);
    const bufB = readFileSync(fileB);
    const spec = resolveFormat(flags.format || "auto", bufA);
    const diff = diffBinaries(bufA, bufB, spec);
    if (flags.json) {
      console.log(JSON.stringify(serializeAst(diff), null, 2));
      return;
    }
    console.log(formatDiffReport(diff, { labelA: fileA, labelB: fileB }));
    return;
  }

  if (cmd === "codegen") {
    const target = positional[0];
    const lang = flags.lang || "ts";
    if (!target) {
      console.error("Error: codegen requires <format-or-spec.json>");
      process.exitCode = 1;
      return;
    }
    const spec = Object.prototype.hasOwnProperty.call(BUILTIN_FORMATS, target)
      ? BUILTIN_FORMATS[target]
      : JSON.parse(readFileSync(target, "utf8"));
    const code = generateCode(spec, lang);
    if (flags.out) {
      writeFileSync(flags.out, code, "utf8");
      console.log(`Generated ${lang} parser for '${spec.id}' -> ${flags.out} (${code.length} bytes)`);
    } else {
      process.stdout.write(code);
    }
    return;
  }

  if (cmd === "workbench") {
    const initialFile = positional[0] || null;
    const port = Number(flags.port || 3892);
    const inst = await startWorkbench({
      port,
      initialFile,
      initialFormat: flags.format || "auto",
    });
    console.log(`binary-struct-lab workbench running at ${inst.url}`);
    console.log("Press Ctrl+C to stop.");
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error("Error:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
