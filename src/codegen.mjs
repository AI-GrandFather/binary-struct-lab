import { parseExpr, validateSpec } from "./engine.mjs";
import { toExpectedBytes } from "./reader.mjs";

function pascalCase(str) {
  return String(str)
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

function snakeCase(str) {
  return String(str)
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function sanitizeIdent(str) {
  return String(str).replace(/[^a-zA-Z0-9_]/g, "_").replace(/^(\d)/, "_$1");
}

function resolveEndianPrim(type, defaultEndian) {
  if (["u16", "i16", "u32", "i32", "u64", "i64", "f32", "f64"].includes(type)) {
    return `${type}${defaultEndian}`;
  }
  return type;
}

// ============================================================================
// Expression Compilers (AST -> TS / Python / C)
// ============================================================================

function compileExprTs(expr, ctxPrefix = "out.") {
  if (typeof expr === "number" || typeof expr === "boolean") return String(expr);
  const ast = parseExpr(expr);
  function emit(node) {
    switch (node.kind) {
      case "literal": return JSON.stringify(node.value);
      case "ident":
        if (node.name === "_remaining") return "c.remaining()";
        if (node.name === "_offset") return "c.tell()";
        if (node.name === "_size") return "c.length";
        if (node.name === "_eof") return "c.eof()";
        if (node.name === "_root") return "root";
        return `${ctxPrefix}${node.name}`;
      case "member": return `(${emit(node.object)} as any).${node.property}`;
      case "unary": return `(${node.op}${emit(node.arg)})`;
      case "ternary": return `(${emit(node.test)} ? ${emit(node.consequent)} : ${emit(node.alternate)})`;
      case "binary": {
        if (node.op === "==" || node.op === "!=") {
          const op = node.op === "==" ? "===" : "!==";
          return `(Number(${emit(node.left)}) ${op} Number(${emit(node.right)}))`;
        }
        return `(${emit(node.left)} ${node.op} ${emit(node.right)})`;
      }
      case "call": {
        const args = node.args.map(emit).join(", ");
        if (node.name === "min") return `Math.min(${args})`;
        if (node.name === "max") return `Math.max(${args})`;
        if (node.name === "abs") return `Math.abs(${args})`;
        if (node.name === "int") return `Math.trunc(${args})`;
        if (node.name === "len") return `(${args}).length`;
        return `${node.name}(${args})`;
      }
      default: return "0";
    }
  }
  return emit(ast);
}

function compileExprPy(expr, fieldMap) {
  if (typeof expr === "number") return String(expr);
  if (typeof expr === "boolean") return expr ? "True" : "False";
  const ast = parseExpr(expr);
  function emit(node) {
    switch (node.kind) {
      case "literal":
        if (node.value === true) return "True";
        if (node.value === false) return "False";
        if (node.value === null) return "None";
        return JSON.stringify(node.value);
      case "ident":
        if (node.name === "_remaining") return "c.remaining()";
        if (node.name === "_offset") return "c.tell()";
        if (node.name === "_size") return "c.length";
        if (node.name === "_eof") return "c.eof()";
        return `f_${snakeCase(node.name)}`;
      case "member":
        return `${emit(node.object)}.${snakeCase(node.property)}`;
      case "unary":
        if (node.op === "!") return `(not ${emit(node.arg)})`;
        return `(${node.op}${emit(node.arg)})`;
      case "ternary":
        return `(${emit(node.consequent)} if ${emit(node.test)} else ${emit(node.alternate)})`;
      case "binary": {
        const opMap = { "&&": "and", "||": "or", "/": "//" };
        const op = opMap[node.op] || node.op;
        if (["<", "<=", ">", ">="].includes(node.op)) {
          return `((${emit(node.left)} or 0) ${op} (${emit(node.right)} or 0))`;
        }
        return `(${emit(node.left)} ${op} ${emit(node.right)})`;
      }
      case "call": {
        const args = node.args.map(emit).join(", ");
        return `${node.name}(${args})`;
      }
      default: return "0";
    }
  }
  return emit(ast);
}

function compileExprC(expr) {
  if (typeof expr === "number" || typeof expr === "boolean") return String(expr);
  const ast = parseExpr(expr);
  function emit(node) {
    switch (node.kind) {
      case "literal":
        if (typeof node.value === "string") return JSON.stringify(node.value);
        if (node.value === true) return "1";
        if (node.value === false) return "0";
        return String(node.value);
      case "ident":
        if (node.name === "_remaining") return "bsl_remaining(c)";
        if (node.name === "_offset") return "c->offset";
        if (node.name === "_size") return "c->len";
        if (node.name === "_eof") return "(c->offset >= c->len)";
        return `out->${snakeCase(node.name)}`;
      case "member":
        return `${emit(node.object)}.${snakeCase(node.property)}`;
      case "unary":
        return `(${node.op}${emit(node.arg)})`;
      case "ternary":
        return `(${emit(node.test)} ? ${emit(node.consequent)} : ${emit(node.alternate)})`;
      case "binary":
        return `(${emit(node.left)} ${node.op} ${emit(node.right)})`;
      default:
        return "0";
    }
  }
  return emit(ast);
}

// ============================================================================
// TypeScript Generator
// ============================================================================

function tsFieldType(field, spec) {
  const t = field.type;
  let base = "unknown";
  if (t === "u64" || t === "u64le" || t === "u64be" || t === "i64" || t === "i64le" || t === "i64be") {
    base = "bigint";
  } else if (["u8", "i8", "u16", "u16le", "u16be", "i16", "i16le", "i16be", "u32", "u32le", "u32be", "i32", "i32le", "i32be", "f32", "f32le", "f32be", "f64", "f64le", "f64be", "bits"].includes(t)) {
    base = "number";
  } else if (t === "ascii" || t === "utf8" || t === "cstr") {
    base = "string";
  } else if (t === "bytes" || t === "magic") {
    base = "Uint8Array";
  } else if (t === "switch") {
    const caseTypes = new Set(
      Object.values(field.cases || {}).map((c) => (typeof c === "string" ? pascalCase(c) : "Uint8Array"))
    );
    caseTypes.add("Uint8Array");
    base = [...caseTypes].join(" | ");
  } else if (spec.types && spec.types[t]) {
    base = pascalCase(t);
  }
  return field.repeat !== undefined ? `${base}[]` : base;
}

function generateTypeScript(spec) {
  const rootName = pascalCase(spec.id);
  const defaultEndian = spec.endian || "le";
  const lines = [
    `// Auto-generated by binary-struct-lab for format: ${spec.id}`,
    `// Zero-dependency TypeScript parser using DataView`,
    "",
    "export class BinaryCursor {",
    "  readonly bytes: Uint8Array;",
    "  readonly view: DataView;",
    "  readonly length: number;",
    "  offset = 0;",
    "  private bitPos = 0;",
    "",
    "  constructor(input: Uint8Array) {",
    "    this.bytes = input;",
    "    this.view = new DataView(input.buffer, input.byteOffset, input.byteLength);",
    "    this.length = input.byteLength;",
    "  }",
    "  tell(): number { return this.offset; }",
    "  remaining(): number { return Math.max(0, this.length - this.offset); }",
    "  eof(): boolean { return this.offset >= this.length; }",
    "  align(): void { if (this.bitPos !== 0) { this.offset += 1; this.bitPos = 0; } }",
    "  seek(pos: number): void { this.bitPos = 0; this.offset = pos; }",
    "  private ensure(n: number): void {",
    "    this.align();",
    "    if (n < 0 || this.offset + n > this.length) throw new Error(`Unexpected EOF at ${this.offset}`);",
    "  }",
    "  u8(): number { this.ensure(1); const v = this.view.getUint8(this.offset); this.offset += 1; return v; }",
    "  i8(): number { this.ensure(1); const v = this.view.getInt8(this.offset); this.offset += 1; return v; }",
    "  u16le(): number { this.ensure(2); const v = this.view.getUint16(this.offset, true); this.offset += 2; return v; }",
    "  u16be(): number { this.ensure(2); const v = this.view.getUint16(this.offset, false); this.offset += 2; return v; }",
    "  i16le(): number { this.ensure(2); const v = this.view.getInt16(this.offset, true); this.offset += 2; return v; }",
    "  i16be(): number { this.ensure(2); const v = this.view.getInt16(this.offset, false); this.offset += 2; return v; }",
    "  u32le(): number { this.ensure(4); const v = this.view.getUint32(this.offset, true); this.offset += 4; return v; }",
    "  u32be(): number { this.ensure(4); const v = this.view.getUint32(this.offset, false); this.offset += 4; return v; }",
    "  i32le(): number { this.ensure(4); const v = this.view.getInt32(this.offset, true); this.offset += 4; return v; }",
    "  i32be(): number { this.ensure(4); const v = this.view.getInt32(this.offset, false); this.offset += 4; return v; }",
    "  u64le(): bigint { this.ensure(8); const v = this.view.getBigUint64(this.offset, true); this.offset += 8; return v; }",
    "  u64be(): bigint { this.ensure(8); const v = this.view.getBigUint64(this.offset, false); this.offset += 8; return v; }",
    "  i64le(): bigint { this.ensure(8); const v = this.view.getBigInt64(this.offset, true); this.offset += 8; return v; }",
    "  i64be(): bigint { this.ensure(8); const v = this.view.getBigInt64(this.offset, false); this.offset += 8; return v; }",
    "  f32le(): number { this.ensure(4); const v = this.view.getFloat32(this.offset, true); this.offset += 4; return v; }",
    "  f32be(): number { this.ensure(4); const v = this.view.getFloat32(this.offset, false); this.offset += 4; return v; }",
    "  f64le(): number { this.ensure(8); const v = this.view.getFloat64(this.offset, true); this.offset += 8; return v; }",
    "  f64be(): number { this.ensure(8); const v = this.view.getFloat64(this.offset, false); this.offset += 8; return v; }",
    "  bits(n: number): number {",
    "    let res = 0, rem = n;",
    "    while (rem > 0) {",
    "      const avail = 8 - this.bitPos, take = Math.min(avail, rem);",
    "      const chunk = (this.bytes[this.offset] >>> (avail - take)) & ((1 << take) - 1);",
    "      res = res * (2 ** take) + chunk; this.bitPos += take;",
    "      if (this.bitPos === 8) { this.bitPos = 0; this.offset += 1; }",
    "      rem -= take;",
    "    }",
    "    return res;",
    "  }",
    "  bytesSlice(n: number): Uint8Array { this.ensure(n); const s = this.bytes.subarray(this.offset, this.offset + n); this.offset += n; return s; }",
    "  ascii(n: number): string { const s = this.bytesSlice(n); let r = ''; for (let i = 0; i < s.length; i++) r += String.fromCharCode(s[i]); return r; }",
    "  utf8(n: number): string { return new TextDecoder('utf-8').decode(this.bytesSlice(n)); }",
    "  cstr(): string {",
    "    this.align(); const start = this.offset; let end = start;",
    "    while (end < this.length && this.bytes[end] !== 0) end++;",
    "    const s = new TextDecoder('utf-8').decode(this.bytes.subarray(start, end));",
    "    this.offset = end < this.length && this.bytes[end] === 0 ? end + 1 : end;",
    "    return s;",
    "  }",
    "  magic(expected: readonly number[]): Uint8Array {",
    "    const actual = this.bytesSlice(expected.length);",
    "    for (let i = 0; i < expected.length; i++) {",
    "      if (actual[i] !== expected[i]) throw new Error(`Magic byte mismatch at index ${i}`);",
    "    }",
    "    return actual;",
    "  }",
    "  subCursor(n: number): BinaryCursor { return new BinaryCursor(this.bytesSlice(n)); }",
    "}",
    "",
  ];

  // Enums
  for (const [enumName, map] of Object.entries(spec.enums || {})) {
    lines.push(`export const ${pascalCase(enumName)} = {`);
    for (const [k, v] of Object.entries(map)) {
      lines.push(`  ${JSON.stringify(Number(k))}: ${JSON.stringify(v)},`);
    }
    lines.push("} as const;", "");
  }

  // Interfaces
  for (const [typeName, typeDef] of Object.entries(spec.types || {})) {
    lines.push(`export interface ${pascalCase(typeName)} {`);
    for (const f of typeDef.fields || []) {
      const opt = f.if ? "?" : "";
      lines.push(`  ${f.name}${opt}: ${tsFieldType(f, spec)};`);
    }
    lines.push("}", "");
  }

  lines.push(`export interface ${rootName} {`);
  for (const f of spec.fields) {
    const opt = f.if ? "?" : "";
    lines.push(`  ${f.name}${opt}: ${tsFieldType(f, spec)};`);
  }
  lines.push("}", "");

  function emitReadSingleTs(field, cursorVar, indent, endianVar) {
    const t = field.type;
    if (["u16", "i16", "u32", "i32", "u64", "i64", "f32", "f64"].includes(t)) {
      return `(${endianVar} === "be" ? ${cursorVar}.${t}be() : ${cursorVar}.${t}le())`;
    }
    if (t === "magic") {
      const exp = Array.from(toExpectedBytes(field.expected));
      return `${cursorVar}.magic([${exp.join(", ")}])`;
    }
    if (t === "bits") return `${cursorVar}.bits(${field.bits ?? field.size ?? 1})`;
    if (t === "ascii") return `${cursorVar}.ascii(Number(${compileExprTs(field.size)}))`;
    if (t === "utf8") return `${cursorVar}.utf8(Number(${compileExprTs(field.size)}))`;
    if (t === "cstr") return `${cursorVar}.cstr()`;
    if (t === "bytes") {
      const sz = field.size !== undefined ? `Number(${compileExprTs(field.size)})` : `${cursorVar}.remaining()`;
      return `${cursorVar}.bytesSlice(${sz})`;
    }
    if (spec.types && spec.types[t]) {
      return `parse${pascalCase(t)}(${cursorVar}, ${endianVar})`;
    }
    return `${cursorVar}.${t}()`;
  }

  function emitStructFnTs(fnName, returnType, fields, structEndian) {
    lines.push(`function ${fnName}(c: BinaryCursor, defaultEndian: "le" | "be" = "${structEndian}"): ${returnType} {`);
    lines.push("  const out: any = {};");
    lines.push("  let endian: 'le' | 'be' = defaultEndian;");
    for (const f of fields) {
      if (f.endianExpr) {
        lines.push(`  endian = (${compileExprTs(f.endianExpr)}) as "le" | "be";`);
      }
      const fe = f.endian ? JSON.stringify(f.endian) : "endian";
      const wrapIf = f.if !== undefined;
      const ind = wrapIf ? "    " : "  ";
      if (wrapIf) lines.push(`  if (${compileExprTs(f.if)}) {`);
      if (f.seek !== undefined) {
        lines.push(`${ind}const _saved_${f.name} = c.tell();`);
        lines.push(`${ind}c.seek(Number(${compileExprTs(f.seek)}));`);
      }

      if (f.repeat !== undefined) {
        lines.push(`${ind}out.${f.name} = [];`);
        if (f.repeat === "eos") {
          lines.push(`${ind}while (!c.eof()) {`);
          lines.push(`${ind}  out.${f.name}.push(${emitReadSingleTs(f, "c", ind + "  ", fe)});`);
          lines.push(`${ind}}`);
        } else {
          lines.push(`${ind}for (let _i = 0, _n = Number(${compileExprTs(f.repeat)}); _i < _n; _i++) {`);
          lines.push(`${ind}  out.${f.name}.push(${emitReadSingleTs(f, "c", ind + "  ", fe)});`);
          lines.push(`${ind}}`);
        }
      } else if (f.type === "switch") {
        const subName = `_sub_${f.name}`;
        if (f.size !== undefined) {
          lines.push(`${ind}const ${subName} = c.subCursor(Number(${compileExprTs(f.size)}));`);
        } else {
          lines.push(`${ind}const ${subName} = c;`);
        }
        lines.push(`${ind}switch (String(${compileExprTs(f.on)})) {`);
        for (const [k, target] of Object.entries(f.cases || {})) {
          const targetName = typeof target === "string" ? target : null;
          lines.push(`${ind}  case ${JSON.stringify(k)}:`);
          if (targetName) {
            lines.push(`${ind}    out.${f.name} = parse${pascalCase(targetName)}(${subName}, ${fe}); break;`);
          } else {
            lines.push(`${ind}    out.${f.name} = ${subName}.bytesSlice(${subName}.remaining()); break;`);
          }
        }
        lines.push(`${ind}  default:`);
        lines.push(`${ind}    out.${f.name} = ${subName}.bytesSlice(${subName}.remaining()); break;`);
        lines.push(`${ind}}`);
      } else if (f.size !== undefined && spec.types && spec.types[f.type]) {
        lines.push(`${ind}out.${f.name} = parse${pascalCase(f.type)}(c.subCursor(Number(${compileExprTs(f.size)})), ${fe});`);
      } else {
        lines.push(`${ind}out.${f.name} = ${emitReadSingleTs(f, "c", ind, fe)};`);
      }

      if (f.seek !== undefined && f.restore) {
        lines.push(`${ind}c.seek(_saved_${f.name});`);
      }
      if (wrapIf) lines.push("  }");
    }
    lines.push(`  return out as ${returnType};`);
    lines.push("}", "");
  }

  for (const [typeName, typeDef] of Object.entries(spec.types || {})) {
    emitStructFnTs(`parse${pascalCase(typeName)}`, pascalCase(typeName), typeDef.fields || [], typeDef.endian || defaultEndian);
  }
  emitStructFnTs(`_parse${rootName}`, rootName, spec.fields, defaultEndian);

  lines.push(`export function parse${rootName}(input: Uint8Array): ${rootName} {`);
  lines.push(`  return _parse${rootName}(new BinaryCursor(input), "${defaultEndian}");`);
  lines.push("}", "");

  return lines.join("\n");
}

// ============================================================================
// Python 3 Generator
// ============================================================================

function pyFieldType(field, spec) {
  const t = field.type;
  let base = "Any";
  if (["u8", "i8", "u16", "u16le", "u16be", "i16", "i16le", "i16be", "u32", "u32le", "u32be", "i32", "i32le", "i32be", "u64", "u64le", "u64be", "i64", "i64le", "i64be", "bits"].includes(t)) {
    base = "int";
  } else if (["f32", "f32le", "f32be", "f64", "f64le", "f64be"].includes(t)) {
    base = "float";
  } else if (t === "ascii" || t === "utf8" || t === "cstr") {
    base = "str";
  } else if (t === "bytes" || t === "magic") {
    base = "bytes";
  } else if (spec.types && spec.types[t]) {
    base = pascalCase(t);
  }
  if (field.repeat !== undefined) base = `list[${base}]`;
  if (field.if !== undefined) base = `${base} | None = None`;
  return base;
}

function generatePython(spec) {
  const rootName = pascalCase(spec.id);
  const rootSnake = snakeCase(spec.id);
  const defaultEndian = spec.endian || "le";

  const lines = [
    `# Auto-generated by binary-struct-lab for format: ${spec.id}`,
    "# Zero-dependency Python 3 parser using dataclasses & struct.unpack_from",
    "from __future__ import annotations",
    "from dataclasses import dataclass, asdict",
    "from enum import IntEnum",
    "import struct",
    "from typing import Any",
    "",
    "class BinaryCursor:",
    "    def __init__(self, data: bytes | bytearray | memoryview) -> None:",
    "        self.buf = memoryview(data)",
    "        self.length = len(self.buf)",
    "        self.offset = 0",
    "        self._bit_pos = 0",
    "",
    "    def tell(self) -> int: return self.offset",
    "    def remaining(self) -> int: return max(0, self.length - self.offset)",
    "    def eof(self) -> bool: return self.offset >= self.length",
    "    def align(self) -> None:",
    "        if self._bit_pos != 0:",
    "            self.offset += 1",
    "            self._bit_pos = 0",
    "    def seek(self, pos: int) -> None:",
    "        self._bit_pos = 0",
    "        self.offset = int(pos)",
    "    def _unpack(self, fmt: str, size: int) -> Any:",
    "        self.align()",
    "        if self.offset + size > self.length:",
    "            raise ValueError(f'Unexpected EOF at offset {self.offset}')",
    "        val = struct.unpack_from(fmt, self.buf, self.offset)[0]",
    "        self.offset += size",
    "        return val",
    "    def u8(self) -> int: return self._unpack('B', 1)",
    "    def i8(self) -> int: return self._unpack('b', 1)",
    "    def u16le(self) -> int: return self._unpack('<H', 2)",
    "    def u16be(self) -> int: return self._unpack('>H', 2)",
    "    def i16le(self) -> int: return self._unpack('<h', 2)",
    "    def i16be(self) -> int: return self._unpack('>h', 2)",
    "    def u32le(self) -> int: return self._unpack('<I', 4)",
    "    def u32be(self) -> int: return self._unpack('>I', 4)",
    "    def i32le(self) -> int: return self._unpack('<i', 4)",
    "    def i32be(self) -> int: return self._unpack('>i', 4)",
    "    def u64le(self) -> int: return self._unpack('<Q', 8)",
    "    def u64be(self) -> int: return self._unpack('>Q', 8)",
    "    def i64le(self) -> int: return self._unpack('<q', 8)",
    "    def i64be(self) -> int: return self._unpack('>q', 8)",
    "    def f32le(self) -> float: return self._unpack('<f', 4)",
    "    def f32be(self) -> float: return self._unpack('>f', 4)",
    "    def f64le(self) -> float: return self._unpack('<d', 8)",
    "    def f64be(self) -> float: return self._unpack('>d', 8)",
    "    def bits(self, n: int) -> int:",
    "        res, rem = 0, n",
    "        while rem > 0:",
    "            avail = 8 - self._bit_pos",
    "            take = min(avail, rem)",
    "            chunk = (self.buf[self.offset] >> (avail - take)) & ((1 << take) - 1)",
    "            res = (res << take) | chunk",
    "            self._bit_pos += take",
    "            if self._bit_pos == 8:",
    "                self._bit_pos = 0",
    "                self.offset += 1",
    "            rem -= take",
    "        return res",
    "    def bytes_slice(self, n: int) -> bytes:",
    "        self.align()",
    "        n = int(n)",
    "        if n < 0 or self.offset + n > self.length:",
    "            raise ValueError(f'Unexpected EOF at offset {self.offset}')",
    "        out = bytes(self.buf[self.offset:self.offset + n])",
    "        self.offset += n",
    "        return out",
    "    def ascii(self, n: int) -> str: return self.bytes_slice(n).decode('latin-1')",
    "    def utf8(self, n: int) -> str: return self.bytes_slice(n).decode('utf-8', errors='replace')",
    "    def cstr(self) -> str:",
    "        self.align()",
    "        start = self.offset",
    "        end = start",
    "        while end < self.length and self.buf[end] != 0: end += 1",
    "        s = bytes(self.buf[start:end]).decode('utf-8', errors='replace')",
    "        self.offset = end + 1 if end < self.length and self.buf[end] == 0 else end",
    "        return s",
    "    def magic(self, expected: bytes) -> bytes:",
    "        actual = self.bytes_slice(len(expected))",
    "        if actual != expected:",
    "            raise ValueError(f'Magic mismatch: expected {expected!r}, got {actual!r}')",
    "        return actual",
    "    def sub_cursor(self, n: int) -> 'BinaryCursor':",
    "        return BinaryCursor(self.bytes_slice(n))",
    "",
  ];

  // Enums
  for (const [enumName, map] of Object.entries(spec.enums || {})) {
    lines.push(`class ${pascalCase(enumName)}(IntEnum):`);
    for (const [k, v] of Object.entries(map)) {
      lines.push(`    ${sanitizeIdent(v).toUpperCase()} = ${Number(k)}`);
    }
    lines.push("");
  }

  // Dataclasses
  for (const [typeName, typeDef] of Object.entries(spec.types || {})) {
    lines.push("@dataclass", `class ${pascalCase(typeName)}:`);
    const fields = typeDef.fields || [];
    if (fields.length === 0) lines.push("    pass");
    for (const f of fields) {
      lines.push(`    ${snakeCase(f.name)}: ${pyFieldType(f, spec)}`);
    }
    lines.push("");
  }

  lines.push("@dataclass", `class ${rootName}:`);
  for (const f of spec.fields) {
    lines.push(`    ${snakeCase(f.name)}: ${pyFieldType(f, spec)}`);
  }
  lines.push("");

  function emitReadSinglePy(field, cursorVar, endianVar) {
    const t = field.type;
    if (["u16", "i16", "u32", "i32", "u64", "i64", "f32", "f64"].includes(t)) {
      return `(${cursorVar}.${t}be() if ${endianVar} == "be" else ${cursorVar}.${t}le())`;
    }
    if (t === "magic") {
      const exp = Array.from(toExpectedBytes(field.expected));
      return `${cursorVar}.magic(bytes([${exp.join(", ")}]))`;
    }
    if (t === "bits") return `${cursorVar}.bits(${field.bits ?? field.size ?? 1})`;
    if (t === "ascii") return `${cursorVar}.ascii(${compileExprPy(field.size)})`;
    if (t === "utf8") return `${cursorVar}.utf8(${compileExprPy(field.size)})`;
    if (t === "cstr") return `${cursorVar}.cstr()`;
    if (t === "bytes") {
      const sz = field.size !== undefined ? compileExprPy(field.size) : `${cursorVar}.remaining()`;
      return `${cursorVar}.bytes_slice(${sz})`;
    }
    if (spec.types && spec.types[t]) {
      return `_parse_${snakeCase(t)}(${cursorVar}, ${endianVar})`;
    }
    return `${cursorVar}.${t}()`;
  }

  function emitStructFnPy(fnName, clsName, fields, structEndian) {
    lines.push(`def ${fnName}(c: BinaryCursor, default_endian: str = "${structEndian}") -> ${clsName}:`);
    lines.push("    endian = default_endian");
    for (const f of fields) {
      const pyName = `f_${snakeCase(f.name)}`;
      if (f.if !== undefined) lines.push(`    ${pyName}: Any = None`);
    }
    for (const f of fields) {
      const pyName = `f_${snakeCase(f.name)}`;
      if (f.endianExpr) {
        lines.push(`    endian = ${compileExprPy(f.endianExpr)}`);
      }
      const fe = f.endian ? JSON.stringify(f.endian) : "endian";
      const wrapIf = f.if !== undefined;
      const ind = wrapIf ? "        " : "    ";
      if (wrapIf) lines.push(`    if ${compileExprPy(f.if)}:`);
      if (f.seek !== undefined) {
        lines.push(`${ind}_saved_${snakeCase(f.name)} = c.tell()`);
        lines.push(`${ind}c.seek(${compileExprPy(f.seek)})`);
      }

      if (f.repeat !== undefined) {
        lines.push(`${ind}${pyName} = []`);
        if (f.repeat === "eos") {
          lines.push(`${ind}while not c.eof():`);
          lines.push(`${ind}    ${pyName}.append(${emitReadSinglePy(f, "c", fe)})`);
        } else {
          lines.push(`${ind}for _ in range(int(${compileExprPy(f.repeat)})):`);
          lines.push(`${ind}    ${pyName}.append(${emitReadSinglePy(f, "c", fe)})`);
        }
      } else if (f.type === "switch") {
        const subName = `_sub_${snakeCase(f.name)}`;
        if (f.size !== undefined) {
          lines.push(`${ind}${subName} = c.sub_cursor(${compileExprPy(f.size)})`);
        } else {
          lines.push(`${ind}${subName} = c`);
        }
        lines.push(`${ind}_tag = str(${compileExprPy(f.on)})`);
        const entries = Object.entries(f.cases || {});
        entries.forEach(([k, target], idx) => {
          const kw = idx === 0 ? "if" : "elif";
          const targetName = typeof target === "string" ? target : null;
          lines.push(`${ind}${kw} _tag == ${JSON.stringify(k)}:`);
          if (targetName) {
            lines.push(`${ind}    ${pyName} = _parse_${snakeCase(targetName)}(${subName}, ${fe})`);
          } else {
            lines.push(`${ind}    ${pyName} = ${subName}.bytes_slice(${subName}.remaining())`);
          }
        });
        const elseKw = entries.length > 0 ? "else:" : "if True:";
        lines.push(`${ind}${elseKw}`);
        lines.push(`${ind}    ${pyName} = ${subName}.bytes_slice(${subName}.remaining())`);
      } else if (f.size !== undefined && spec.types && spec.types[f.type]) {
        lines.push(`${ind}${pyName} = _parse_${snakeCase(f.type)}(c.sub_cursor(${compileExprPy(f.size)}), ${fe})`);
      } else {
        lines.push(`${ind}${pyName} = ${emitReadSinglePy(f, "c", fe)}`);
      }

      if (f.seek !== undefined && f.restore) {
        lines.push(`${ind}c.seek(_saved_${snakeCase(f.name)})`);
      }
    }
    const ctorArgs = fields.map((f) => `${snakeCase(f.name)}=f_${snakeCase(f.name)}`).join(", ");
    lines.push(`    return ${clsName}(${ctorArgs})`, "");
  }

  for (const [typeName, typeDef] of Object.entries(spec.types || {})) {
    emitStructFnPy(`_parse_${snakeCase(typeName)}`, pascalCase(typeName), typeDef.fields || [], typeDef.endian || defaultEndian);
  }
  emitStructFnPy(`_parse_${rootSnake}`, rootName, spec.fields, defaultEndian);

  lines.push(`def parse_${rootSnake}(data: bytes) -> ${rootName}:`);
  lines.push(`    return _parse_${rootSnake}(BinaryCursor(data), "${defaultEndian}")`);
  lines.push("");
  lines.push('if __name__ == "__main__":');
  lines.push("    import sys, json");
  lines.push("    raw = open(sys.argv[1], 'rb').read()");
  lines.push(`    parsed = parse_${rootSnake}(raw)`);
  lines.push("    print(json.dumps(asdict(parsed), default=lambda o: o.hex() if isinstance(o, (bytes, bytearray)) else str(o), indent=2))");
  lines.push("");

  return lines.join("\n");
}

// ============================================================================
// C11 Generator (zero-allocation bounds-checked parser header)
// ============================================================================

function cPrimitiveType(t) {
  switch (t) {
    case "u8": return "uint8_t";
    case "i8": return "int8_t";
    case "u16": case "u16le": case "u16be": return "uint16_t";
    case "i16": case "i16le": case "i16be": return "int16_t";
    case "u32": case "u32le": case "u32be": return "uint32_t";
    case "i32": case "i32le": case "i32be": return "int32_t";
    case "u64": case "u64le": case "u64be": return "uint64_t";
    case "i64": case "i64le": case "i64be": return "int64_t";
    case "f32": case "f32le": case "f32be": return "float";
    case "f64": case "f64le": case "f64be": return "double";
    case "bits": return "uint64_t";
    default: return null;
  }
}

function generateC(spec) {
  const rootName = pascalCase(spec.id);
  const rootSnake = snakeCase(spec.id);
  const guard = `BSL_${rootSnake.toUpperCase()}_H`;
  const defaultEndian = spec.endian || "le";

  const lines = [
    `/* Auto-generated by binary-struct-lab for format: ${spec.id} */`,
    "/* Standalone, bounds-checked, zero-dependency C11 parser header */",
    `#ifndef ${guard}`,
    `#define ${guard}`,
    "",
    "#include <stdint.h>",
    "#include <stddef.h>",
    "#include <stdbool.h>",
    "#include <string.h>",
    "",
    "typedef struct { const uint8_t *buf; size_t len; size_t offset; } BslCursor;",
    "typedef struct { const uint8_t *ptr; size_t len; } BslSlice;",
    "",
    "static inline size_t bsl_remaining(const BslCursor *c) {",
    "    return c->offset <= c->len ? (c->len - c->offset) : 0;",
    "}",
    "static inline int bsl_read_u8(BslCursor *c, uint8_t *out) {",
    "    if (bsl_remaining(c) < 1) return -1;",
    "    *out = c->buf[c->offset++]; return 0;",
    "}",
    "static inline int bsl_read_i8(BslCursor *c, int8_t *out) {",
    "    uint8_t v = 0; if (bsl_read_u8(c, &v) != 0) return -1; *out = (int8_t)v; return 0;",
    "}",
    "static inline int bsl_read_u16le(BslCursor *c, uint16_t *out) {",
    "    if (bsl_remaining(c) < 2) return -1;",
    "    const uint8_t *p = c->buf + c->offset; c->offset += 2;",
    "    *out = (uint16_t)p[0] | ((uint16_t)p[1] << 8); return 0;",
    "}",
    "static inline int bsl_read_u16be(BslCursor *c, uint16_t *out) {",
    "    if (bsl_remaining(c) < 2) return -1;",
    "    const uint8_t *p = c->buf + c->offset; c->offset += 2;",
    "    *out = ((uint16_t)p[0] << 8) | (uint16_t)p[1]; return 0;",
    "}",
    "static inline int bsl_read_u32le(BslCursor *c, uint32_t *out) {",
    "    if (bsl_remaining(c) < 4) return -1;",
    "    const uint8_t *p = c->buf + c->offset; c->offset += 4;",
    "    *out = (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);",
    "    return 0;",
    "}",
    "static inline int bsl_read_u32be(BslCursor *c, uint32_t *out) {",
    "    if (bsl_remaining(c) < 4) return -1;",
    "    const uint8_t *p = c->buf + c->offset; c->offset += 4;",
    "    *out = ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];",
    "    return 0;",
    "}",
    "static inline int bsl_read_u64le(BslCursor *c, uint64_t *out) {",
    "    uint32_t lo = 0, hi = 0;",
    "    if (bsl_read_u32le(c, &lo) != 0 || bsl_read_u32le(c, &hi) != 0) return -1;",
    "    *out = (uint64_t)lo | ((uint64_t)hi << 32); return 0;",
    "}",
    "static inline int bsl_read_u64be(BslCursor *c, uint64_t *out) {",
    "    uint32_t hi = 0, lo = 0;",
    "    if (bsl_read_u32be(c, &hi) != 0 || bsl_read_u32be(c, &lo) != 0) return -1;",
    "    *out = ((uint64_t)hi << 32) | (uint64_t)lo; return 0;",
    "}",
    "static inline int bsl_read_slice(BslCursor *c, size_t n, BslSlice *out) {",
    "    if (bsl_remaining(c) < n) return -1;",
    "    out->ptr = c->buf + c->offset; out->len = n; c->offset += n; return 0;",
    "}",
    "static inline int bsl_read_magic(BslCursor *c, const uint8_t *exp, size_t n, BslSlice *out) {",
    "    if (bsl_read_slice(c, n, out) != 0) return -1;",
    "    return memcmp(out->ptr, exp, n) == 0 ? 0 : -2;",
    "}",
    "",
  ];

  // Enums
  for (const [enumName, map] of Object.entries(spec.enums || {})) {
    const cEnum = `Bsl${pascalCase(enumName)}`;
    lines.push("typedef enum {");
    const entries = Object.entries(map);
    entries.forEach(([k, v], i) => {
      const comma = i + 1 < entries.length ? "," : "";
      lines.push(`    ${snakeCase(enumName).toUpperCase()}_${sanitizeIdent(v).toUpperCase()} = ${Number(k)}${comma}`);
    });
    lines.push(`} ${cEnum};`, "");
  }

  // Struct definitions
  function emitCStructDef(name, fields) {
    lines.push("typedef struct {");
    for (const f of fields) {
      const fn = snakeCase(f.name);
      if (f.repeat !== undefined) {
        lines.push(`    BslSlice ${fn}_raw; /* repeated ${f.type} */`);
      } else if (f.type === "switch") {
        lines.push(`    BslSlice ${fn};`);
      } else if (spec.types && spec.types[f.type]) {
        lines.push(`    Bsl${pascalCase(f.type)} ${fn};`);
      } else {
        const pt = cPrimitiveType(f.type);
        if (pt) {
          lines.push(`    ${pt} ${fn};`);
        } else {
          lines.push(`    BslSlice ${fn};`);
        }
      }
    }
    lines.push(`} Bsl${name};`, "");
  }

  for (const [typeName, typeDef] of Object.entries(spec.types || {})) {
    emitCStructDef(pascalCase(typeName), typeDef.fields || []);
  }
  emitCStructDef(rootName, spec.fields);

  // Parser functions
  function emitCParserFn(name, fields, structEndian) {
    const fnName = `bsl_parse_${snakeCase(name)}`;
    lines.push(`static inline int ${fnName}(BslCursor *c, Bsl${name} *out) {`);
    lines.push("    memset(out, 0, sizeof(*out));");
    for (const f of fields) {
      const fn = snakeCase(f.name);
      const wrapIf = f.if !== undefined;
      const ind = wrapIf ? "        " : "    ";
      if (wrapIf) lines.push(`    if (${compileExprC(f.if)}) {`);

      if (f.repeat !== undefined) {
        lines.push(`${ind}if (bsl_read_slice(c, bsl_remaining(c), &out->${fn}_raw) != 0) return -1;`);
      } else if (f.type === "magic") {
        const exp = Array.from(toExpectedBytes(f.expected));
        lines.push(`${ind}{ static const uint8_t _m_${fn}[] = { ${exp.join(", ")} };`);
        lines.push(`${ind}  if (bsl_read_magic(c, _m_${fn}, sizeof(_m_${fn}), &out->${fn}) != 0) return -2; }`);
      } else if (spec.types && spec.types[f.type]) {
        lines.push(`${ind}if (bsl_parse_${snakeCase(f.type)}(c, &out->${fn}) != 0) return -1;`);
      } else if (f.type === "bytes" || f.type === "ascii" || f.type === "utf8" || f.type === "switch") {
        const sz = f.size !== undefined ? `(size_t)(${compileExprC(f.size)})` : "bsl_remaining(c)";
        lines.push(`${ind}if (bsl_read_slice(c, ${sz}, &out->${fn}) != 0) return -1;`);
      } else if (f.type === "cstr") {
        lines.push(`${ind}{ size_t _s = c->offset; while (c->offset < c->len && c->buf[c->offset] != 0) c->offset++;`);
        lines.push(`${ind}  out->${fn}.ptr = c->buf + _s; out->${fn}.len = c->offset - _s;`);
        lines.push(`${ind}  if (c->offset < c->len) c->offset++; }`);
      } else {
        const resolved = resolveEndianPrim(f.type, f.endian || structEndian);
        const readerFn = `bsl_read_${resolved}`;
        if (["u8", "i8", "u16le", "u16be", "u32le", "u32be", "u64le", "u64be"].includes(resolved)) {
          lines.push(`${ind}if (${readerFn}(c, &out->${fn}) != 0) return -1;`);
        } else {
          lines.push(`${ind}if (bsl_read_slice(c, 4, (BslSlice *)(void *)&out->${fn}) != 0) return -1;`);
        }
      }

      if (wrapIf) lines.push("    }");
    }
    lines.push("    return 0;", "}", "");
  }

  for (const [typeName, typeDef] of Object.entries(spec.types || {})) {
    emitCParserFn(pascalCase(typeName), typeDef.fields || [], typeDef.endian || defaultEndian);
  }
  emitCParserFn(rootName, spec.fields, defaultEndian);

  lines.push(`static inline int bsl_parse_${rootSnake}_buffer(const uint8_t *buf, size_t len, Bsl${rootName} *out) {`);
  lines.push("    BslCursor c = { buf, len, 0 };");
  lines.push(`    return bsl_parse_${rootSnake}(&c, out);`);
  lines.push("}", "", `#endif /* ${guard} */`, "");

  return lines.join("\n");
}

/**
 * Generate standalone, zero-dependency parser source code from any format spec.
 * @param {object} spec
 * @param {"ts" | "py" | "c"} lang
 */
export function generateCode(spec, lang) {
  validateSpec(spec);
  if (lang === "ts" || lang === "typescript") return generateTypeScript(spec);
  if (lang === "py" || lang === "python") return generatePython(spec);
  if (lang === "c") return generateC(spec);
  throw new Error(`Unsupported codegen target language '${lang}'. Expected: ts, py, or c.`);
}
