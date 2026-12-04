import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const file = "server/workspace-restore-holders.ts";
let source = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
if (createHash("sha256").update(source).digest("hex") !== "6bc0f237a0b10eaffc62df898637f2d6edad27dacf1dfd793747bdc947a31aa7") {
  throw new Error("Unexpected restore probe source");
}

source = `import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
` + source
  .replace("$ErrorActionPreference = 'Stop'", `$ErrorActionPreference = 'Stop'
function Mark([string]$stage) {
  [IO.File]::AppendAllText($env:RESTORE_TRACE, $stage + ' ' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + [Environment]::NewLine)
}
Mark 'reading'`)
  .replace("foreach ($file", "Mark 'decoded'\nforeach ($file")
  .replace("  try { $handle", "  Mark 'opening'\n  try { $handle")
  .replace("catch [UnauthorizedAccessException] { exit 3 }", "catch [UnauthorizedAccessException] { Mark 'denied'; exit 3 }")
  .replace("catch [IO.IOException] { exit 2 }", "catch [IO.IOException] { Mark 'busy'; exit 2 }\n  Mark 'closed'")
  .replace("    const probe = spawnSync(powershell", `    const traceDir = mkdtempSync(join(tmpdir(), "restore-stage-"));
    const trace = join(traceDir, "events");
    const started = Date.now();
    const probe = spawnSync(powershell`)
  .replace("      windowsHide: true", `      env: { ...process.env, RESTORE_TRACE: trace },
      windowsHide: true`)
  .replace("    assertWindowsRestoreProbe(probe);", `    const elapsed = Date.now() - started;
    const stages: string[] = [];
    if (existsSync(trace)) {
      for (const line of readFileSync(trace, "utf8").split(/\\r?\\n/)) {
        const event = /^(reading|decoded|opening|busy|denied|closed) ([0-9]{13})$/.exec(line);
        if (event) stages.push(event[1] + "@" + (Number(event[2]) - started));
      }
    }
    rmSync(traceDir, { recursive: true });
    console.error("RESTORE_STAGE_MS", stages.join(",") || "no-marker", "elapsed", elapsed,
      "exit", probe.status, "timeout", probe.error?.code === "ETIMEDOUT");
    assertWindowsRestoreProbe(probe);`);
writeFileSync(file, source);
