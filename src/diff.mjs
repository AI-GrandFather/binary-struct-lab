import { dissect } from "./engine.mjs";

function formatHexRange(start, end) {
  return `0x${start.toString(16)}..0x${end.toString(16)}`;
}

function valuesEqual(nodeA, nodeB) {
  if (nodeA.kind !== nodeB.kind) return false;
  if (nodeA.kind === "bytes") {
    return nodeA.rawLength === nodeB.rawLength && nodeA.value === nodeB.value;
  }
  return nodeA.value === nodeB.value;
}

function walkDiff(nodeA, nodeB, changes, stats) {
  // Both structs: compare children by field name
  if (nodeA.kind === "struct" && nodeB.kind === "struct") {
    const mapA = new Map((nodeA.children || []).map((c) => [c.name, c]));
    const mapB = new Map((nodeB.children || []).map((c) => [c.name, c]));
    const allKeys = new Set([...mapA.keys(), ...mapB.keys()]);
    for (const key of allKeys) {
      const a = mapA.get(key);
      const b = mapB.get(key);
      if (a && !b) {
        stats.removed++;
        changes.push({
          status: "removed",
          path: a.path,
          type: a.type,
          before: a.value,
          beforeDisplay: a.display,
          offsetA: [a.startOffset, a.endOffset],
        });
      } else if (!a && b) {
        stats.added++;
        changes.push({
          status: "added",
          path: b.path,
          type: b.type,
          after: b.value,
          afterDisplay: b.display,
          offsetB: [b.startOffset, b.endOffset],
        });
      } else {
        walkDiff(a, b, changes, stats);
      }
    }
    return;
  }

  // Both arrays: compare element by index
  if (nodeA.kind === "array" && nodeB.kind === "array") {
    const listA = nodeA.children || [];
    const listB = nodeB.children || [];
    const maxLen = Math.max(listA.length, listB.length);
    for (let i = 0; i < maxLen; i++) {
      const a = listA[i];
      const b = listB[i];
      if (a && !b) {
        stats.removed++;
        changes.push({
          status: "removed",
          path: a.path,
          type: a.type,
          before: a.value,
          beforeDisplay: a.display,
          offsetA: [a.startOffset, a.endOffset],
        });
      } else if (!a && b) {
        stats.added++;
        changes.push({
          status: "added",
          path: b.path,
          type: b.type,
          after: b.value,
          afterDisplay: b.display,
          offsetB: [b.startOffset, b.endOffset],
        });
      } else {
        walkDiff(a, b, changes, stats);
      }
    }
    return;
  }

  // Leaf or kind mismatch
  stats.totalLeavesCompared++;
  if (!valuesEqual(nodeA, nodeB)) {
    stats.changed++;
    changes.push({
      status: "changed",
      path: nodeA.path || nodeB.path,
      type: nodeA.type === nodeB.type ? nodeA.type : `${nodeA.type} -> ${nodeB.type}`,
      before: nodeA.value,
      after: nodeB.value,
      beforeDisplay: nodeA.display,
      afterDisplay: nodeB.display,
      offsetA: [nodeA.startOffset, nodeA.endOffset],
      offsetB: [nodeB.startOffset, nodeB.endOffset],
    });
  } else {
    stats.unchanged++;
  }
}

/**
 * Semantic Field-Level Binary Diff.
 * Dissects two binaries using the same format spec and reports exact changed,
 * added, and removed fields with their byte offsets.
 */
export function diffBinaries(bufA, bufB, spec) {
  const resA = dissect(bufA, spec);
  const resB = dissect(bufB, spec);
  const changes = [];
  const stats = {
    totalLeavesCompared: 0,
    unchanged: 0,
    changed: 0,
    added: 0,
    removed: 0,
  };
  walkDiff(resA.ast, resB.ast, changes, stats);
  return {
    format: spec.id,
    formatName: spec.name || spec.id,
    byteLengthA: resA.byteLength,
    byteLengthB: resB.byteLength,
    identical: changes.length === 0,
    stats,
    changes,
  };
}

/**
 * Format a semantic diff report for terminal display.
 */
export function formatDiffReport(diff, { labelA = "A", labelB = "B" } = {}) {
  const lines = [
    `Semantic Binary Diff [${diff.format}] (${labelA}: ${diff.byteLengthA}B vs ${labelB}: ${diff.byteLengthB}B)`,
  ];
  if (diff.identical) {
    lines.push("  No semantic field differences detected.");
    return lines.join("\n");
  }
  lines.push(
    `  Summary: ${diff.stats.changed} changed, ${diff.stats.added} added, ${diff.stats.removed} removed (${diff.stats.unchanged} unchanged)`
  );
  lines.push("");
  for (const c of diff.changes) {
    if (c.status === "changed") {
      lines.push(
        `  ~ ${c.path}: ${c.beforeDisplay} -> ${c.afterDisplay}  (@${labelA} ${formatHexRange(c.offsetA[0], c.offsetA[1])}, @${labelB} ${formatHexRange(c.offsetB[0], c.offsetB[1])})`
      );
    } else if (c.status === "added") {
      lines.push(
        `  + ${c.path}: ${c.afterDisplay}  (@${labelB} ${formatHexRange(c.offsetB[0], c.offsetB[1])})`
      );
    } else if (c.status === "removed") {
      lines.push(
        `  - ${c.path}: ${c.beforeDisplay}  (@${labelA} ${formatHexRange(c.offsetA[0], c.offsetA[1])})`
      );
    }
  }
  return lines.join("\n");
}
