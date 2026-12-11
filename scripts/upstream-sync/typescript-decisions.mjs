#!/usr/bin/env node
// Compare parsed source, including type signatures, rather than deleting
// whitespace from text (which would change strings and can alter JS semantics).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = createRequire(require.resolve("@typescript/typescript6"))("@typescript/old");

const [inventory, output] = process.argv.slice(2);
if (!output) throw new Error("Usage from product repository: node typescript-decisions.mjs inventory.json output.json");
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
const cache = new Map();
function parsed(path, entry) {
  if (!entry) return "";
  const key = entry + path.slice(path.lastIndexOf("."));
  if (cache.has(key)) return cache.get(key);
  const content = execFileSync("git", ["cat-file", "blob", entry.split(":")[1]], { encoding: "utf8", maxBuffer: 12_000_000 });
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  let canonical = null;
  if (!source.parseDiagnostics.length) {
    // Preserve code-generation hints, type directives, license notices and
    // shebangs verbatim. Ordinary prose comments may differ.
    const directives = [];
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, source.languageVariant, content);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if (token === ts.SyntaxKind.ShebangTrivia || ((token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) &&
          /@|#|copyright|license|eslint|istanbul|c8 ignore|vite-ignore|prettier|oxlint|^\/\/\//i.test(scanner.getTokenText()))) {
        directives.push(scanner.getTokenText());
      }
    }
    canonical = JSON.stringify(directives) + "\n" + printer.printFile(source);
  }
  cache.set(key, canonical);
  return canonical;
}

const selected = {};
const temporary = mkdtempSync(join(tmpdir(), "source-equivalence-"));
try {
  for (const row of JSON.parse(readFileSync(inventory)).rows) {
    if (row.category !== "requires_review" || !row.original_upstream_delta || row.relocation_evidence ||
        !row.candidate || !row.vendor || !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(row.path)) continue;
    const entries = [row.common, row.baseline, row.vendor, row.candidate];
    if (entries.filter(Boolean).some(e => !e.startsWith("100644:"))) continue;
    const [common, ours, vendor, final] = entries.map(entry => parsed(row.path, entry));
    if ([common, ours, vendor, final].includes(null)) continue;
    let reason, category = "imported_with_adaptation";
    if (ours === vendor && ours === final) {
      reason = "Baseline, vendor and candidate have identical parsed code and type declarations. Only ordinary comments or printed layout differ.";
      category = "already_equivalent";
    } else if (common === ours && vendor === final) {
      reason = "The baseline has the ancestor's parsed code. The candidate has the vendor's parsed code, including types and compiler directives.";
    } else if (common !== null && ours && vendor) {
      for (const [i, text] of [common, ours, vendor].entries()) writeFileSync(join(temporary, String(i)), text);
      const merged = spawnSync("git", ["merge-file", "-p", join(temporary, "1"), join(temporary, "0"), join(temporary, "2")], { encoding: "utf8", maxBuffer: 12_000_000 });
      if (merged.status === 0 && merged.stdout === final) reason = "A three-way merge of canonical TypeScript printer output exactly reproduces the candidate source, including types and recorded directives.";
    }
    if (reason) selected[row.path] = { category, reason, fingerprint: row.fingerprint, evidence: ["scripts/upstream-sync/typescript-decisions.mjs"] };
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
writeFileSync(output, JSON.stringify(selected, null, 2) + "\n");
console.log(Object.keys(selected).length, "source decisions reproduced");
