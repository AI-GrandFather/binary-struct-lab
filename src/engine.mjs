import { BinaryReader, BinaryParseError, crc32, formatHex } from "./reader.mjs";

// ============================================================================
// Safe Expression Parser & Evaluator (zero eval / zero Function)
// ============================================================================

function tokenizeExpr(source) {
  const tokens = [];
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      let start = i;
      if (ch === "0" && (source[i + 1] === "x" || source[i + 1] === "X")) {
        i += 2;
        while (i < len && /[0-9a-fA-F]/.test(source[i])) i++;
        tokens.push({ type: "number", value: parseInt(source.slice(start, i), 16) });
      } else {
        while (i < len && source[i] >= "0" && source[i] <= "9") i++;
        if (source[i] === "." && source[i + 1] >= "0" && source[i + 1] <= "9") {
          i++;
          while (i < len && source[i] >= "0" && source[i] <= "9") i++;
        }
        tokens.push({ type: "number", value: Number(source.slice(start, i)) });
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let str = "";
      while (i < len && source[i] !== quote) {
        if (source[i] === "\\" && i + 1 < len) {
          i++;
          const esc = source[i];
          if (esc === "n") str += "\n";
          else if (esc === "r") str += "\r";
          else if (esc === "t") str += "\t";
          else if (esc === "0") str += "\0";
          else str += esc;
        } else {
          str += source[i];
        }
        i++;
      }
      if (i >= len) throw new Error(`Unterminated string literal in expression: ${source}`);
      i++;
      tokens.push({ type: "string", value: str });
      continue;
    }
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      let start = i;
      while (i < len && /[a-zA-Z0-9_]/.test(source[i])) i++;
      const ident = source.slice(start, i);
      if (ident === "true") tokens.push({ type: "boolean", value: true });
      else if (ident === "false") tokens.push({ type: "boolean", value: false });
      else if (ident === "null") tokens.push({ type: "null", value: null });
      else tokens.push({ type: "ident", value: ident });
      continue;
    }
    const three = source.slice(i, i + 3);
    if (three === ">>>") {
      tokens.push({ type: "op", value: three });
      i += 3;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||", "<<", ">>"].includes(two)) {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/%<>&^|!~?:().,".includes(ch)) {
      tokens.push({ type: ch === "(" || ch === ")" || ch === "." || ch === "," ? "punct" : "op", value: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected character '${ch}' in expression: ${source}`);
  }
  tokens.push({ type: "eof", value: null });
  return tokens;
}

const EXPR_CACHE = new Map();

export function parseExpr(source) {
  if (typeof source !== "string") {
    return { kind: "literal", value: source };
  }
  const cached = EXPR_CACHE.get(source);
  if (cached) return cached;

  const tokens = tokenizeExpr(source);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const matchOp = (ops) => {
    const t = peek();
    if (t.type === "op" && ops.includes(t.value)) {
      pos++;
      return t.value;
    }
    return null;
  };

  function parseTernary() {
    let node = parseLogicalOr();
    if (matchOp(["?"])) {
      const consequent = parseTernary();
      if (!matchOp([":"])) throw new Error(`Expected ':' in ternary expression: ${source}`);
      const alternate = parseTernary();
      return { kind: "ternary", test: node, consequent, alternate };
    }
    return node;
  }

  function parseLogicalOr() {
    let left = parseLogicalAnd();
    let op;
    while ((op = matchOp(["||"]))) {
      left = { kind: "binary", op, left, right: parseLogicalAnd() };
    }
    return left;
  }

  function parseLogicalAnd() {
    let left = parseBitOr();
    let op;
    while ((op = matchOp(["&&"]))) {
      left = { kind: "binary", op, left, right: parseBitOr() };
    }
    return left;
  }

  function parseBitOr() {
    let left = parseBitXor();
    let op;
    while ((op = matchOp(["|"]))) {
      left = { kind: "binary", op, left, right: parseBitXor() };
    }
    return left;
  }

  function parseBitXor() {
    let left = parseBitAnd();
    let op;
    while ((op = matchOp(["^"]))) {
      left = { kind: "binary", op, left, right: parseBitAnd() };
    }
    return left;
  }

  function parseBitAnd() {
    let left = parseEquality();
    let op;
    while ((op = matchOp(["&"]))) {
      left = { kind: "binary", op, left, right: parseEquality() };
    }
    return left;
  }

  function parseEquality() {
    let left = parseRelational();
    let op;
    while ((op = matchOp(["==", "!="]))) {
      left = { kind: "binary", op, left, right: parseRelational() };
    }
    return left;
  }

  function parseRelational() {
    let left = parseShift();
    let op;
    while ((op = matchOp(["<", "<=", ">", ">="]))) {
      left = { kind: "binary", op, left, right: parseShift() };
    }
    return left;
  }

  function parseShift() {
    let left = parseAdditive();
    let op;
    while ((op = matchOp(["<<", ">>", ">>>"]))) {
      left = { kind: "binary", op, left, right: parseAdditive() };
    }
    return left;
  }

  function parseAdditive() {
    let left = parseMultiplicative();
    let op;
    while ((op = matchOp(["+", "-"]))) {
      left = { kind: "binary", op, left, right: parseMultiplicative() };
    }
    return left;
  }

  function parseMultiplicative() {
    let left = parseUnary();
    let op;
    while ((op = matchOp(["*", "/", "%"]))) {
      left = { kind: "binary", op, left, right: parseUnary() };
    }
    return left;
  }

  function parseUnary() {
    const op = matchOp(["!", "-", "~", "+"]);
    if (op) {
      return { kind: "unary", op, arg: parseUnary() };
    }
    return parsePostfix();
  }

  function parsePostfix() {
    let node = parsePrimary();
    while (true) {
      const t = peek();
      if (t.type === "punct" && t.value === ".") {
        next();
        const prop = next();
        if (prop.type !== "ident") {
          throw new Error(`Expected property name after '.' in expression: ${source}`);
        }
        node = { kind: "member", object: node, property: prop.value };
      } else if (t.type === "punct" && t.value === "(" && node.kind === "ident") {
        next();
        const args = [];
        if (!(peek().type === "punct" && peek().value === ")")) {
          args.push(parseTernary());
          while (peek().type === "punct" && peek().value === ",") {
            next();
            args.push(parseTernary());
          }
        }
        const close = next();
        if (close.type !== "punct" || close.value !== ")") {
          throw new Error(`Expected ')' in function call in expression: ${source}`);
        }
        node = { kind: "call", name: node.name, args };
      } else {
        break;
      }
    }
    return node;
  }

  function parsePrimary() {
    const t = peek();
    if (t.type === "number" || t.type === "string" || t.type === "boolean" || t.type === "null") {
      next();
      return { kind: "literal", value: t.value };
    }
    if (t.type === "ident") {
      next();
      return { kind: "ident", name: t.value };
    }
    if (t.type === "punct" && t.value === "(") {
      next();
      const expr = parseTernary();
      const close = next();
      if (close.type !== "punct" || close.value !== ")") {
        throw new Error(`Expected ')' in expression: ${source}`);
      }
      return expr;
    }
    throw new Error(`Unexpected token '${t.value}' in expression: ${source}`);
  }

  const ast = parseTernary();
  if (peek().type !== "eof") {
    throw new Error(`Unexpected trailing token '${peek().value}' in expression: ${source}`);
  }
  EXPR_CACHE.set(source, ast);
  return ast;
}

const BUILTIN_FNS = {
  min: (...args) => Math.min(...args.map(Number)),
  max: (...args) => Math.max(...args.map(Number)),
  abs: (x) => Math.abs(Number(x)),
  int: (x) => Math.trunc(Number(x)),
  len: (x) => (x && typeof x.length === "number" ? x.length : 0),
};

function num(v) {
  return typeof v === "bigint" ? Number(v) : Number(v);
}

function evalAst(node, scope) {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "ident":
      return Object.prototype.hasOwnProperty.call(scope, node.name) ? scope[node.name] : undefined;
    case "member": {
      const obj = evalAst(node.object, scope);
      if (obj == null || typeof obj !== "object") return undefined;
      if (node.property === "__proto__" || node.property === "constructor" || node.property === "prototype") {
        return undefined;
      }
      return obj[node.property];
    }
    case "call": {
      const fn = BUILTIN_FNS[node.name];
      if (!fn) throw new Error(`Unknown expression function: ${node.name}`);
      const args = node.args.map((a) => evalAst(a, scope));
      return fn(...args);
    }
    case "unary": {
      const v = evalAst(node.arg, scope);
      if (node.op === "!") return !v;
      if (node.op === "-") return -num(v);
      if (node.op === "+") return +num(v);
      if (node.op === "~") return ~num(v);
      throw new Error(`Unknown unary op: ${node.op}`);
    }
    case "ternary":
      return evalAst(node.test, scope)
        ? evalAst(node.consequent, scope)
        : evalAst(node.alternate, scope);
    case "binary": {
      if (node.op === "&&") return evalAst(node.left, scope) && evalAst(node.right, scope);
      if (node.op === "||") return evalAst(node.left, scope) || evalAst(node.right, scope);
      const l = evalAst(node.left, scope);
      const r = evalAst(node.right, scope);
      if (node.op === "==") {
        if (typeof l === "bigint" || typeof r === "bigint") return num(l) === num(r);
        return l === r;
      }
      if (node.op === "!=") {
        if (typeof l === "bigint" || typeof r === "bigint") return num(l) !== num(r);
        return l !== r;
      }
      const ln = num(l);
      const rn = num(r);
      switch (node.op) {
        case "+": return typeof l === "string" || typeof r === "string" ? String(l) + String(r) : ln + rn;
        case "-": return ln - rn;
        case "*": return ln * rn;
        case "/": return rn === 0 ? 0 : ln / rn;
        case "%": return rn === 0 ? 0 : ln % rn;
        case "<": return ln < rn;
        case "<=": return ln <= rn;
        case ">": return ln > rn;
        case ">=": return ln >= rn;
        case "<<": return ln << rn;
        case ">>": return ln >> rn;
        case ">>>": return ln >>> rn;
        case "&": return ln & rn;
        case "^": return ln ^ rn;
        case "|": return ln | rn;
        default: throw new Error(`Unknown binary op: ${node.op}`);
      }
    }
    default:
      throw new Error(`Unknown AST node kind: ${node.kind}`);
  }
}

export function evaluateExpr(expr, scope) {
  if (typeof expr === "number" || typeof expr === "boolean") return expr;
  const ast = parseExpr(expr);
  return evalAst(ast, scope);
}

// ============================================================================
// Spec Validation & Dissector Engine
// ============================================================================

const PRIMITIVE_TYPES = new Set([
  "u8", "i8",
  "u16", "u16le", "u16be", "i16", "i16le", "i16be",
  "u32", "u32le", "u32be", "i32", "i32le", "i32be",
  "u64", "u64le", "u64be", "i64", "i64le", "i64be",
  "f32", "f32le", "f32be", "f64", "f64le", "f64be",
  "bits", "ascii", "utf8", "cstr", "bytes", "magic",
]);

export function validateSpec(spec) {
  if (!spec || typeof spec !== "object") {
    throw new Error("Format spec must be an object");
  }
  if (!spec.id || typeof spec.id !== "string") {
    throw new Error("Format spec must have a string 'id'");
  }
  if (!Array.isArray(spec.fields)) {
    throw new Error(`Format spec '${spec.id}' must have a 'fields' array`);
  }
  return true;
}

function resolveEndianPrimitive(type, defaultEndian) {
  if (["u16", "i16", "u32", "i32", "u64", "i64", "f32", "f64"].includes(type)) {
    return `${type}${defaultEndian}`;
  }
  return type;
}

function formatScalarDisplay(value, enumLabel, type) {
  if (typeof value === "bigint") {
    const hex = "0x" + value.toString(16);
    const base = `${value.toString()} (${hex})`;
    return enumLabel ? `${enumLabel} (${base})` : base;
  }
  if (typeof value === "number") {
    if (enumLabel) return `${enumLabel} (${value})`;
    if (type && (type.startsWith("u32") || type.startsWith("u16")) && value > 255) {
      return `${value} (0x${value.toString(16).toUpperCase()})`;
    }
    return String(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  return String(value);
}

function lookupEnum(spec, enumDef, value) {
  if (!enumDef) return undefined;
  const map = typeof enumDef === "string" ? spec.enums?.[enumDef] : enumDef;
  if (!map) return undefined;
  const key = String(value);
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function makeScope(currentValues, parentValues, rootValues, reader, parentStartOffset) {
  return {
    ...currentValues,
    _parent: parentValues,
    _root: rootValues,
    _offset: reader.globalTell(),
    _localOffset: reader.tell(),
    _remaining: reader.remaining(),
    _eof: reader.eof(),
    _size: reader.length,
    _parentStart: parentStartOffset,
  };
}

function readSingleValue(reader, field, spec, ctx) {
  const { path, endian, scope, rootValues, parentValues, warnings } = ctx;
  const rawType = field.type;
  const resolvedType = resolveEndianPrimitive(rawType, endian);

  const isComposite =
    rawType === "struct" ||
    rawType === "switch" ||
    (spec.types && Object.prototype.hasOwnProperty.call(spec.types, rawType));

  if (isComposite && field.size !== undefined) {
    const subLen = Number(evaluateExpr(field.size, scope));
    const subStart = reader.globalTell();
    const subReader = field.inflate
      ? reader.inflateSubReader(subLen, field.inflate)
      : reader.subReader(subLen);
    const subEnd = reader.globalTell();
    const childField = { ...field, size: undefined, inflate: undefined };
    const result = readSingleValue(subReader, childField, spec, {
      ...ctx,
      scope: makeScope(ctx.currentValues, parentValues, rootValues, subReader, subStart),
    });
    result.node.startOffset = subStart;
    result.node.endOffset = subEnd;
    result.node.size = subEnd - subStart;
    return result;
  }

  if (rawType === "switch") {
    const tagVal = evaluateExpr(field.on, scope);
    const tagKey = String(tagVal);
    const cases = field.cases || {};
    let branch = Object.prototype.hasOwnProperty.call(cases, tagKey) ? cases[tagKey] : field.default;
    if (!branch) {
      const start = reader.globalTell();
      const rem = reader.remaining();
      const raw = reader.bytesSlice(rem);
      const end = reader.globalTell();
      return {
        value: raw,
        node: {
          name: field.name,
          path,
          kind: "bytes",
          type: `bytes[${raw.length}]`,
          startOffset: start,
          endOffset: end,
          size: end - start,
          value: formatHex(raw, 16),
          rawLength: raw.length,
          display: formatHex(raw, 16),
          doc: field.doc,
        },
      };
    }
    if (typeof branch === "string") {
      branch = { name: field.name, type: branch, doc: field.doc };
    } else {
      branch = { ...branch, name: field.name, doc: branch.doc ?? field.doc };
    }
    return readSingleValue(reader, branch, spec, ctx);
  }

  if (spec.types && Object.prototype.hasOwnProperty.call(spec.types, rawType)) {
    const typeDef = spec.types[rawType];
    return readStruct(reader, field.name, path, typeDef, spec, {
      endian: typeDef.endian || field.endian || endian,
      rootValues,
      parentValues: ctx.currentValues,
      warnings,
      typeName: rawType,
      doc: field.doc ?? typeDef.doc,
    });
  }

  if (rawType === "struct") {
    return readStruct(reader, field.name, path, field, spec, {
      endian: field.endian || endian,
      rootValues,
      parentValues: ctx.currentValues,
      warnings,
      typeName: "struct",
      doc: field.doc,
    });
  }

  const start = reader.globalTell();
  let value;
  let kind = "scalar";
  let display;
  let enumLabel;
  let rawLength;

  if (resolvedType === "bits") {
    const width = Number(evaluateExpr(field.bits ?? field.size ?? 1, scope));
    value = reader.bits(width);
    enumLabel = lookupEnum(spec, field.enum, value);
    display = formatScalarDisplay(value, enumLabel, `bits(${width})`);
  } else if (resolvedType === "ascii") {
    const n = Number(evaluateExpr(field.size, scope));
    value = reader.ascii(n);
    display = formatScalarDisplay(value, undefined, "ascii");
  } else if (resolvedType === "utf8") {
    const n = Number(evaluateExpr(field.size, scope));
    value = reader.utf8(n);
    display = formatScalarDisplay(value, undefined, "utf8");
  } else if (resolvedType === "cstr") {
    const maxLen = field.size !== undefined ? Number(evaluateExpr(field.size, scope)) : reader.remaining();
    value = reader.cstr(maxLen);
    display = formatScalarDisplay(value, undefined, "cstr");
  } else if (resolvedType === "bytes") {
    const n = field.size !== undefined ? Number(evaluateExpr(field.size, scope)) : reader.remaining();
    const slice = reader.bytesSlice(n);
    kind = "bytes";
    rawLength = slice.length;
    value = slice;
    display = formatHex(slice, 16);
  } else if (resolvedType === "magic") {
    const slice = reader.magic(field.expected);
    kind = "bytes";
    rawLength = slice.length;
    value = slice;
    display = `OK [${formatHex(slice, slice.length)}]`;
  } else if (PRIMITIVE_TYPES.has(resolvedType) && typeof reader[resolvedType] === "function") {
    value = reader[resolvedType]();
    enumLabel = lookupEnum(spec, field.enum, value);
    display = formatScalarDisplay(value, enumLabel, resolvedType);
  } else {
    throw new BinaryParseError(`Unknown field type '${rawType}' for field '${field.name}'`, start);
  }

  const end = reader.globalTell();
  const node = {
    name: field.name,
    path,
    kind,
    type: resolvedType === "bits" ? `bits(${field.bits ?? field.size ?? 1})` : resolvedType,
    startOffset: start,
    endOffset: end,
    size: end - start,
    value: kind === "bytes" ? formatHex(value, 32) : value,
    ...(rawLength !== undefined ? { rawLength } : {}),
    ...(enumLabel !== undefined ? { enumLabel } : {}),
    display,
    ...(field.doc ? { doc: field.doc } : {}),
  };

  if (field.verify && field.verify.type === "crc32") {
    const vScope = makeScope(ctx.currentValues, parentValues, rootValues, reader, ctx.parentStartOffset);
    vScope._offset = start;
    const vStart = Number(evaluateExpr(field.verify.start, vScope));
    const vEnd = Number(evaluateExpr(field.verify.end, vScope));
    const computed = crc32(reader.rootBytes, vStart, vEnd);
    const actual = Number(value) >>> 0;
    const ok = computed === actual;
    node.verified = {
      ok,
      algorithm: "crc32",
      expected: "0x" + computed.toString(16).padStart(8, "0").toUpperCase(),
      actual: "0x" + actual.toString(16).padStart(8, "0").toUpperCase(),
    };
    node.display += ok ? " [CRC32 OK]" : ` [CRC32 MISMATCH: expected ${node.verified.expected}]`;
    if (!ok) {
      warnings.push(`CRC32 mismatch at ${path}: actual ${node.verified.actual} != expected ${node.verified.expected}`);
    }
  }

  return { value, node };
}

function readStruct(reader, name, path, structDef, spec, options) {
  const startOffset = reader.globalTell();
  let endian = options.endian || spec.endian || "le";
  const values = {};
  const children = [];
  const rootValues = options.rootValues ?? values;
  const parentValues = options.parentValues ?? null;
  const warnings = options.warnings;

  for (const field of structDef.fields || []) {
    if (field.endianExpr) {
      const eScope = makeScope(values, parentValues, rootValues, reader, startOffset);
      endian = String(evaluateExpr(field.endianExpr, eScope));
    }
    const fieldEndian = field.endian || endian;
    const scope = makeScope(values, parentValues, rootValues, reader, startOffset);

    if (field.if !== undefined) {
      const cond = evaluateExpr(field.if, scope);
      if (!cond) continue;
    }

    const savedOffset = reader.tell();
    let didSeek = false;
    if (field.seek !== undefined) {
      const target = Number(evaluateExpr(field.seek, scope));
      reader.seekGlobal(target);
      didSeek = true;
    }

    const fieldPath = path ? `${path}.${field.name}` : field.name;

    if (field.repeat !== undefined) {
      const arrStart = reader.globalTell();
      const arrValues = [];
      const arrChildren = [];
      let index = 0;

      if (field.repeat === "eos") {
        while (!reader.eof()) {
          const itemBefore = reader.globalTell();
          const itemScope = makeScope(values, parentValues, rootValues, reader, startOffset);
          itemScope._index = index;
          const itemRes = readSingleValue(reader, { ...field, name: `[${index}]`, repeat: undefined }, spec, {
            path: `${fieldPath}[${index}]`,
            endian: fieldEndian,
            scope: itemScope,
            currentValues: values,
            rootValues,
            parentValues,
            parentStartOffset: startOffset,
            warnings,
          });
          arrValues.push(itemRes.value);
          arrChildren.push(itemRes.node);
          index++;
          if (reader.globalTell() === itemBefore) {
            warnings.push(`Stopped repeat:'eos' at ${fieldPath}[${index}] due to zero-byte progress`);
            break;
          }
        }
      } else if (typeof field.repeat === "object" && field.repeat.until) {
        while (!reader.eof()) {
          const itemBefore = reader.globalTell();
          const itemScope = makeScope(values, parentValues, rootValues, reader, startOffset);
          itemScope._index = index;
          const itemRes = readSingleValue(reader, { ...field, name: `[${index}]`, repeat: undefined }, spec, {
            path: `${fieldPath}[${index}]`,
            endian: fieldEndian,
            scope: itemScope,
            currentValues: values,
            rootValues,
            parentValues,
            parentStartOffset: startOffset,
            warnings,
          });
          arrValues.push(itemRes.value);
          arrChildren.push(itemRes.node);
          index++;
          const postScope = makeScope(values, parentValues, rootValues, reader, startOffset);
          postScope._last = itemRes.value;
          postScope._index = index;
          if (evaluateExpr(field.repeat.until, postScope)) break;
          if (reader.globalTell() === itemBefore) break;
        }
      } else {
        const count = Number(evaluateExpr(field.repeat, scope));
        for (let i = 0; i < count; i++) {
          const itemScope = makeScope(values, parentValues, rootValues, reader, startOffset);
          itemScope._index = i;
          const itemRes = readSingleValue(reader, { ...field, name: `[${i}]`, repeat: undefined }, spec, {
            path: `${fieldPath}[${i}]`,
            endian: fieldEndian,
            scope: itemScope,
            currentValues: values,
            rootValues,
            parentValues,
            parentStartOffset: startOffset,
            warnings,
          });
          arrValues.push(itemRes.value);
          arrChildren.push(itemRes.node);
        }
      }

      const arrEnd = reader.globalTell();
      values[field.name] = arrValues;
      children.push({
        name: field.name,
        path: fieldPath,
        kind: "array",
        type: `${field.type}[${arrChildren.length}]`,
        startOffset: arrStart,
        endOffset: arrEnd,
        size: arrEnd - arrStart,
        value: `[${arrChildren.length} items]`,
        display: `[${arrChildren.length} items]`,
        children: arrChildren,
        ...(field.doc ? { doc: field.doc } : {}),
      });
    } else {
      const res = readSingleValue(reader, field, spec, {
        path: fieldPath,
        endian: fieldEndian,
        scope,
        currentValues: values,
        rootValues,
        parentValues,
        parentStartOffset: startOffset,
        warnings,
      });
      values[field.name] = res.value;
      children.push(res.node);
    }

    if (didSeek && field.restore) {
      reader.seek(savedOffset);
    }
  }

  const endOffset = reader.globalTell();
  const minStart = children.length > 0 ? Math.min(startOffset, ...children.map((c) => c.startOffset)) : startOffset;
  const maxEnd = children.length > 0 ? Math.max(endOffset, ...children.map((c) => c.endOffset)) : endOffset;

  return {
    value: values,
    node: {
      name,
      path,
      kind: "struct",
      type: options.typeName || "struct",
      startOffset: minStart,
      endOffset: maxEnd,
      size: maxEnd - minStart,
      value: `{${children.length} fields}`,
      display: `${options.typeName || "struct"} (${maxEnd - minStart} bytes)`,
      children,
      ...(options.doc ? { doc: options.doc } : {}),
    },
  };
}

export function flattenLeaves(ast) {
  const leaves = [];
  function walk(node) {
    if (!node.children || node.children.length === 0) {
      leaves.push(node);
      return;
    }
    for (const child of node.children) walk(child);
  }
  walk(ast);
  leaves.sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);
  return leaves;
}

export function findNodeAtOffset(ast, offset) {
  const leaves = flattenLeaves(ast);
  for (const leaf of leaves) {
    if (offset >= leaf.startOffset && offset < leaf.endOffset) {
      return leaf;
    }
  }
  return null;
}

export function serializeAst(ast) {
  return JSON.parse(
    JSON.stringify(ast, (_k, v) => (typeof v === "bigint" ? v.toString() : v))
  );
}

export function dissect(buffer, spec) {
  validateSpec(spec);
  const reader = new BinaryReader(buffer);
  const warnings = [];
  const errors = [];

  try {
    const res = readStruct(reader, spec.id, "", spec, spec, {
      endian: spec.endian || "le",
      rootValues: null,
      parentValues: null,
      warnings,
      typeName: spec.id,
      doc: spec.description,
    });
    const flatLeaves = flattenLeaves(res.node);
    return {
      format: spec.id,
      formatName: spec.name || spec.id,
      byteLength: reader.length,
      bytesConsumed: reader.globalTell(),
      ast: res.node,
      value: res.value,
      flatLeaves,
      warnings,
      errors,
    };
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    throw err;
  }
}
