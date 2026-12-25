# Contributing to binary-struct-lab

Thanks for your interest in contributing to **binary-struct-lab**.

## Design Principles

- **Zero external dependencies**: Use only Node.js built-in modules (`node:fs`, `node:http`, `node:zlib`, etc.).
- **No `eval()` or dynamic code execution** in the expression engine.
- **Exact byte-offset tracking**: Every AST node must carry accurate root-relative `[startOffset, endOffset]` bounds.
- **Verified codegen**: Any changes to `src/codegen.mjs` must produce valid, runnable TypeScript, Python 3, and C11 parsers verified by `npm test`.

## Running Tests

```bash
npm test
```

## Adding a Built-In Format

1. Add the declarative JSON specification in `src/formats.mjs` with accurate `magic` bytes, `enums`, and `types`.
2. Add a programmatic valid binary builder in `src/samples.mjs`.
3. Add dissection, byte-range invariant, and codegen tests in `test/run.mjs`.
