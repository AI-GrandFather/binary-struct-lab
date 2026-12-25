import http from "node:http";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { dissect, serializeAst } from "./engine.mjs";
import { BUILTIN_FORMATS, detectFormat, listFormats } from "./formats.mjs";
import { generateCode } from "./codegen.mjs";
import { buildSampleBinary } from "./samples.mjs";

export function renderWorkbenchHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>binary-struct-lab — Interactive Hex-to-AST Dissector</title>
  <style>
    :root {
      --bg: #0d1117;
      --panel: #161b22;
      --panel-2: #1c222b;
      --border: #30363d;
      --text: #e6edf3;
      --muted: #8b949e;
      --accent: #58a6ff;
      --ok: #3fb950;
      --warn: #d29922;
      --err: #f85149;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    header {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 16px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    .brand {
      font-family: var(--mono);
      font-weight: 700;
      font-size: 15px;
      color: var(--accent);
      margin-right: 8px;
    }
    .controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      flex: 1;
    }
    button, select, label.btn {
      background: var(--panel-2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 5px 10px;
      font-size: 12px;
      cursor: pointer;
      font-family: var(--sans);
    }
    button:hover, select:hover, label.btn:hover { border-color: var(--accent); }
    button.primary { background: #1f6feb; border-color: #388bfd; color: #fff; }
    .samples { display: flex; gap: 4px; align-items: center; }
    .samples span { font-size: 11px; color: var(--muted); margin-right: 2px; }
    .status {
      font-family: var(--mono);
      font-size: 12px;
      color: var(--muted);
      margin-left: auto;
    }
    main {
      flex: 1;
      display: grid;
      grid-template-columns: 1.05fr 1fr;
      min-height: 0;
    }
    .pane {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-right: 1px solid var(--border);
    }
    .pane:last-child { border-right: none; }
    .pane-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 12px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      font-size: 12px;
      color: var(--muted);
    }
    .tabs { display: flex; gap: 4px; }
    .tab {
      background: transparent;
      border: 1px solid transparent;
      color: var(--muted);
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 12px;
    }
    .tab.active {
      background: var(--panel-2);
      border-color: var(--border);
      color: var(--text);
    }
    .pane-body {
      flex: 1;
      overflow: auto;
      padding: 12px;
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.6;
    }
    .hex-row {
      display: flex;
      gap: 12px;
      white-space: pre;
    }
    .hex-off { color: var(--muted); user-select: none; min-width: 68px; }
    .hex-bytes { display: flex; gap: 4px; min-width: 392px; }
    .hex-ascii { display: flex; color: var(--muted); }
    .bcell, .acell {
      padding: 0 2px;
      border-radius: 3px;
      cursor: pointer;
      transition: background 80ms;
    }
    .bcell.hl, .acell.hl {
      outline: 1.5px solid #fff;
      background: #1f6feb !important;
      color: #fff !important;
    }
    .ast-node { margin-left: 14px; }
    .ast-root { margin-left: 0; }
    .ast-row {
      display: flex;
      align-items: baseline;
      gap: 8px;
      padding: 2px 6px;
      border-radius: 4px;
      cursor: pointer;
    }
    .ast-row:hover { background: rgba(88, 166, 255, 0.12); }
    .ast-row.selected { background: rgba(31, 111, 235, 0.35); outline: 1px solid var(--accent); }
    .ast-toggle { width: 12px; display: inline-block; color: var(--muted); user-select: none; }
    .ast-name { color: #79c0ff; font-weight: 600; }
    .ast-type { color: #d2a8ff; font-size: 11px; }
    .ast-val { color: #a5d6ff; }
    .ast-range { color: var(--muted); font-size: 11px; margin-left: auto; }
    .badge-ok { color: var(--ok); font-size: 11px; }
    .badge-err { color: var(--err); font-size: 11px; }
    textarea.spec-editor {
      width: 100%;
      height: calc(100% - 40px);
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 10px;
      font-family: var(--mono);
      font-size: 12px;
      resize: none;
    }
    pre.code-out {
      margin: 8px 0 0;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 12px;
      overflow: auto;
      height: calc(100% - 44px);
      font-size: 12px;
      line-height: 1.5;
    }
    .hidden { display: none !important; }
    .error-banner {
      background: rgba(248, 81, 73, 0.15);
      border: 1px solid var(--err);
      color: #ffa198;
      padding: 8px 12px;
      border-radius: 6px;
      margin-bottom: 10px;
      font-size: 12px;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">binary-struct-lab</div>
    <div class="controls">
      <label class="btn">
        Open Binary
        <input id="fileInput" type="file" style="display:none" />
      </label>
      <select id="formatSelect">
        <option value="auto">Format: Auto-Detect</option>
      </select>
      <div class="samples">
        <span>Samples:</span>
        <button data-sample="png">PNG</button>
        <button data-sample="elf64">ELF64</button>
        <button data-sample="wav">WAV</button>
        <button data-sample="zip">ZIP</button>
        <button data-sample="sqlite3">SQLite3</button>
      </div>
    </div>
    <div id="statusText" class="status">Ready</div>
  </header>

  <main>
    <section class="pane">
      <div class="pane-header">
        <span>Hex &amp; ASCII Dump (click any byte to locate AST field)</span>
        <span id="hexMeta">0 bytes</span>
      </div>
      <div id="hexPane" class="pane-body"></div>
    </section>

    <section class="pane">
      <div class="pane-header">
        <div class="tabs">
          <button class="tab active" data-tab="ast">AST Tree</button>
          <button class="tab" data-tab="spec">Spec Editor</button>
          <button class="tab" data-tab="codegen">Codegen (TS / Py / C)</button>
        </div>
        <span id="astMeta"></span>
      </div>

      <div id="tab-ast" class="pane-body"></div>

      <div id="tab-spec" class="pane-body hidden">
        <div style="display:flex; gap:8px; margin-bottom:8px;">
          <button id="applySpecBtn" class="primary">Apply Spec &amp; Dissect</button>
          <span id="specStatus" style="color:var(--muted); font-size:12px; align-self:center;"></span>
        </div>
        <textarea id="specEditor" class="spec-editor" spellcheck="false"></textarea>
      </div>

      <div id="tab-codegen" class="pane-body hidden">
        <div style="display:flex; gap:8px; align-items:center;">
          <button class="cg-lang primary" data-lang="ts">TypeScript</button>
          <button class="cg-lang" data-lang="py">Python 3</button>
          <button class="cg-lang" data-lang="c">C11</button>
          <button id="copyCodeBtn" style="margin-left:auto;">Copy Code</button>
        </div>
        <pre id="codeOut" class="code-out"></pre>
      </div>
    </section>
  </main>

  <script>
    const PALETTE = [
      "rgba(88,166,255,0.22)",
      "rgba(63,185,80,0.22)",
      "rgba(210,168,255,0.22)",
      "rgba(210,153,34,0.22)",
      "rgba(255,123,114,0.22)",
      "rgba(121,192,255,0.22)",
      "rgba(86,211,100,0.22)",
      "rgba(242,204,96,0.22)"
    ];

    const state = {
      fileName: "",
      bytesBase64: "",
      bytes: new Uint8Array(0),
      formats: {},
      formatId: "auto",
      customSpec: null,
      dissection: null,
      selectedPath: null,
      codegenLang: "ts"
    };

    const hexPane = document.getElementById("hexPane");
    const astPane = document.getElementById("tab-ast");
    const specEditor = document.getElementById("specEditor");
    const formatSelect = document.getElementById("formatSelect");
    const statusText = document.getElementById("statusText");
    const hexMeta = document.getElementById("hexMeta");
    const astMeta = document.getElementById("astMeta");
    const codeOut = document.getElementById("codeOut");

    function base64ToBytes(b64) {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return arr;
    }

    function bytesToBase64(bytes) {
      let s = "";
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return btoa(s);
    }

    function hexRange(s, e) {
      return "0x" + s.toString(16) + "..0x" + e.toString(16);
    }

    function highlightBytes(start, end, scroll) {
      const prev = hexPane.querySelectorAll(".hl");
      for (let i = 0; i < prev.length; i++) prev[i].classList.remove("hl");
      let firstEl = null;
      for (let off = start; off < end; off++) {
        const b = document.getElementById("b-" + off);
        const a = document.getElementById("a-" + off);
        if (b) {
          b.classList.add("hl");
          if (!firstEl) firstEl = b;
        }
        if (a) a.classList.add("hl");
      }
      if (scroll && firstEl) {
        firstEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }

    function selectAstPath(path, scroll) {
      state.selectedPath = path;
      const rows = astPane.querySelectorAll(".ast-row.selected");
      for (let i = 0; i < rows.length; i++) rows[i].classList.remove("selected");
      const target = astPane.querySelector('[data-path="' + CSS.escape(path) + '"]');
      if (target) {
        target.classList.add("selected");
        if (scroll) target.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }

    function renderHex(bytes, flatLeaves) {
      const byteColor = new Array(bytes.length).fill("");
      const byteLeaf = new Array(bytes.length).fill(null);
      for (let i = 0; i < flatLeaves.length; i++) {
        const leaf = flatLeaves[i];
        const col = PALETTE[i % PALETTE.length];
        for (let o = leaf.startOffset; o < leaf.endOffset && o < bytes.length; o++) {
          byteColor[o] = col;
          byteLeaf[o] = leaf;
        }
      }

      const frag = document.createDocumentFragment();
      const maxRender = Math.min(bytes.length, 4096);
      for (let row = 0; row < maxRender; row += 16) {
        const rowEl = document.createElement("div");
        rowEl.className = "hex-row";

        const offEl = document.createElement("span");
        offEl.className = "hex-off";
        offEl.textContent = row.toString(16).padStart(8, "0");
        rowEl.appendChild(offEl);

        const bytesEl = document.createElement("span");
        bytesEl.className = "hex-bytes";
        const asciiEl = document.createElement("span");
        asciiEl.className = "hex-ascii";

        for (let col = 0; col < 16; col++) {
          const idx = row + col;
          if (idx >= maxRender) break;
          const v = bytes[idx];
          const bSpan = document.createElement("span");
          bSpan.id = "b-" + idx;
          bSpan.className = "bcell";
          bSpan.textContent = v.toString(16).padStart(2, "0").toUpperCase();
          if (byteColor[idx]) bSpan.style.background = byteColor[idx];

          const aSpan = document.createElement("span");
          aSpan.id = "a-" + idx;
          aSpan.className = "acell";
          aSpan.textContent = v >= 32 && v <= 126 ? String.fromCharCode(v) : ".";
          if (byteColor[idx]) aSpan.style.background = byteColor[idx];

          const leaf = byteLeaf[idx];
          if (leaf) {
            const onPick = () => {
              highlightBytes(leaf.startOffset, leaf.endOffset, false);
              selectAstPath(leaf.path, true);
            };
            bSpan.title = leaf.path + " (" + leaf.type + ") = " + leaf.display;
            aSpan.title = bSpan.title;
            bSpan.addEventListener("click", onPick);
            aSpan.addEventListener("click", onPick);
          }

          bytesEl.appendChild(bSpan);
          asciiEl.appendChild(aSpan);
        }
        rowEl.appendChild(bytesEl);
        rowEl.appendChild(asciiEl);
        frag.appendChild(rowEl);
      }

      hexPane.innerHTML = "";
      hexPane.appendChild(frag);
      hexMeta.textContent = bytes.length + " bytes" + (bytes.length > maxRender ? " (showing first 4096)" : "");
    }

    function renderAstNode(node, isRoot) {
      const wrap = document.createElement("div");
      wrap.className = isRoot ? "ast-root" : "ast-node";

      const row = document.createElement("div");
      row.className = "ast-row";
      row.dataset.path = node.path || node.name;

      const hasKids = Array.isArray(node.children) && node.children.length > 0;
      const toggle = document.createElement("span");
      toggle.className = "ast-toggle";
      toggle.textContent = hasKids ? "▾" : "·";
      row.appendChild(toggle);

      const nameEl = document.createElement("span");
      nameEl.className = "ast-name";
      nameEl.textContent = node.name;
      row.appendChild(nameEl);

      const typeEl = document.createElement("span");
      typeEl.className = "ast-type";
      typeEl.textContent = node.type;
      row.appendChild(typeEl);

      const valEl = document.createElement("span");
      valEl.className = "ast-val";
      valEl.textContent = node.display;
      row.appendChild(valEl);

      if (node.verified) {
        const badge = document.createElement("span");
        badge.className = node.verified.ok ? "badge-ok" : "badge-err";
        badge.textContent = node.verified.ok ? "✓" : "✗";
        row.appendChild(badge);
      }

      const rangeEl = document.createElement("span");
      rangeEl.className = "ast-range";
      rangeEl.textContent = hexRange(node.startOffset, node.endOffset);
      row.appendChild(rangeEl);

      row.addEventListener("mouseenter", () => {
        highlightBytes(node.startOffset, node.endOffset, false);
      });
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        highlightBytes(node.startOffset, node.endOffset, true);
        selectAstPath(node.path || node.name, false);
      });

      wrap.appendChild(row);

      if (hasKids) {
        const kidsWrap = document.createElement("div");
        for (let i = 0; i < node.children.length; i++) {
          kidsWrap.appendChild(renderAstNode(node.children[i], false));
        }
        toggle.addEventListener("click", (e) => {
          e.stopPropagation();
          const hidden = kidsWrap.classList.toggle("hidden");
          toggle.textContent = hidden ? "▸" : "▾";
        });
        wrap.appendChild(kidsWrap);
      }

      return wrap;
    }

    async function runDissect() {
      if (!state.bytesBase64) return;
      statusText.textContent = "Dissecting...";
      const res = await fetch("/api/dissect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bytesBase64: state.bytesBase64,
          formatId: state.customSpec ? undefined : state.formatId,
          customSpec: state.customSpec || undefined
        })
      });
      const data = await res.json();
      if (!res.ok) {
        astPane.innerHTML = '<div class="error-banner">' + (data.error || "Dissect failed") + "</div>";
        statusText.textContent = "Error";
        return;
      }
      state.dissection = data;
      renderHex(state.bytes, data.flatLeaves || []);
      astPane.innerHTML = "";
      if (data.warnings && data.warnings.length > 0) {
        const warnDiv = document.createElement("div");
        warnDiv.className = "error-banner";
        warnDiv.textContent = "Warnings: " + data.warnings.join("; ");
        astPane.appendChild(warnDiv);
      }
      astPane.appendChild(renderAstNode(data.ast, true));
      astMeta.textContent = data.format + " • " + (data.flatLeaves || []).length + " leaf fields";
      statusText.textContent = (state.fileName || "sample") + " [" + data.format + "]";

      if (!state.customSpec && state.formats[data.format]) {
        specEditor.value = JSON.stringify(state.formats[data.format], null, 2);
      }
      await refreshCodegen();
    }

    async function refreshCodegen() {
      const formatId = state.dissection ? state.dissection.format : (state.formatId === "auto" ? "png" : state.formatId);
      const res = await fetch("/api/codegen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          formatId: state.customSpec ? undefined : formatId,
          customSpec: state.customSpec || undefined,
          lang: state.codegenLang
        })
      });
      const data = await res.json();
      codeOut.textContent = res.ok ? data.code : ("Error: " + (data.error || "codegen failed"));
    }

    async function loadSample(formatId) {
      const res = await fetch("/api/sample/" + encodeURIComponent(formatId));
      const data = await res.json();
      state.fileName = data.fileName;
      state.bytesBase64 = data.bytesBase64;
      state.bytes = base64ToBytes(data.bytesBase64);
      state.formatId = formatId;
      state.customSpec = null;
      formatSelect.value = formatId;
      await runDissect();
    }

    // Wire UI events
    document.getElementById("fileInput").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const buf = new Uint8Array(await file.arrayBuffer());
      state.fileName = file.name;
      state.bytes = buf;
      state.bytesBase64 = bytesToBase64(buf);
      state.customSpec = null;
      state.formatId = "auto";
      formatSelect.value = "auto";
      await runDissect();
    });

    formatSelect.addEventListener("change", async () => {
      state.formatId = formatSelect.value;
      state.customSpec = null;
      await runDissect();
    });

    document.querySelectorAll("[data-sample]").forEach((btn) => {
      btn.addEventListener("click", () => loadSample(btn.dataset.sample));
    });

    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        const name = tab.dataset.tab;
        ["ast", "spec", "codegen"].forEach((k) => {
          document.getElementById("tab-" + k).classList.toggle("hidden", k !== name);
        });
      });
    });

    document.getElementById("applySpecBtn").addEventListener("click", async () => {
      const specStatus = document.getElementById("specStatus");
      try {
        state.customSpec = JSON.parse(specEditor.value);
        specStatus.textContent = "Spec parsed";
        await runDissect();
      } catch (err) {
        specStatus.textContent = "JSON Error: " + err.message;
      }
    });

    document.querySelectorAll(".cg-lang").forEach((btn) => {
      btn.addEventListener("click", async () => {
        document.querySelectorAll(".cg-lang").forEach((b) => b.classList.remove("primary"));
        btn.classList.add("primary");
        state.codegenLang = btn.dataset.lang;
        await refreshCodegen();
      });
    });

    document.getElementById("copyCodeBtn").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(codeOut.textContent);
        statusText.textContent = "Copied " + state.codegenLang.toUpperCase() + " parser to clipboard";
      } catch (_) {
        statusText.textContent = "Select and copy from preview";
      }
    });

    async function boot() {
      const fmtsRes = await fetch("/api/formats");
      const fmtsData = await fmtsRes.json();
      for (const spec of fmtsData.specs) {
        state.formats[spec.id] = spec;
        const opt = document.createElement("option");
        opt.value = spec.id;
        opt.textContent = spec.id + " — " + spec.name;
        formatSelect.appendChild(opt);
      }
      const stRes = await fetch("/api/state");
      const stData = await stRes.json();
      if (stData.bytesBase64) {
        state.fileName = stData.fileName || "input.bin";
        state.bytesBase64 = stData.bytesBase64;
        state.bytes = base64ToBytes(stData.bytesBase64);
        state.formatId = stData.formatId || "auto";
        formatSelect.value = state.formatId;
        await runDissect();
      } else {
        await loadSample("png");
      }
    }

    boot();
  </script>
</body>
</html>`;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > 16 * 1024 * 1024) {
        reject(new Error("Request body exceeds 16 MB limit"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Start the local zero-CDN interactive workbench server.
 */
export function startWorkbench({ port = 3892, host = "127.0.0.1", initialFile = null, initialFormat = "auto" } = {}) {
  const initialState = {
    fileName: initialFile ? basename(initialFile) : null,
    bytesBase64: initialFile ? readFileSync(initialFile).toString("base64") : null,
    formatId: initialFormat || "auto",
  };
  const html = renderWorkbenchHtml();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${host}:${port}`);

    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/formats") {
        sendJson(res, 200, {
          formats: listFormats(),
          specs: Object.values(BUILTIN_FORMATS),
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/state") {
        sendJson(res, 200, initialState);
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/sample/")) {
        const fmt = url.pathname.slice("/api/sample/".length);
        const buf = buildSampleBinary(fmt);
        sendJson(res, 200, {
          formatId: fmt,
          fileName: `sample.${fmt}`,
          bytesBase64: buf.toString("base64"),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/dissect") {
        const body = await readJsonBody(req);
        const buf = Buffer.from(body.bytesBase64 || "", "base64");
        let spec = body.customSpec;
        if (!spec) {
          const fmtId = !body.formatId || body.formatId === "auto" ? detectFormat(buf) : body.formatId;
          if (!fmtId || !BUILTIN_FORMATS[fmtId]) {
            sendJson(res, 400, { error: "Could not detect format. Choose a built-in format or provide a custom spec." });
            return;
          }
          spec = BUILTIN_FORMATS[fmtId];
        }
        const result = dissect(buf, spec);
        sendJson(res, 200, {
          format: result.format,
          formatName: result.formatName,
          byteLength: result.byteLength,
          bytesConsumed: result.bytesConsumed,
          ast: serializeAst(result.ast),
          flatLeaves: serializeAst(result.flatLeaves),
          warnings: result.warnings,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/codegen") {
        const body = await readJsonBody(req);
        const spec = body.customSpec || BUILTIN_FORMATS[body.formatId];
        if (!spec) {
          sendJson(res, 400, { error: `Unknown format: ${body.formatId}` });
          return;
        }
        const code = generateCode(spec, body.lang || "ts");
        sendJson(res, 200, { lang: body.lang || "ts", code });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      resolve({
        server,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
