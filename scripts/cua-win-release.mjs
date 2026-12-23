import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const PIN = "0.84.0";
export const CONTRACT = "0.9.0";

export function windowsRelease(arch) {
  if (arch !== "arm64" && arch !== "x64") throw new Error("Unsupported Windows CUA architecture");
  const arm = arch === "arm64";
  return {
    version: PIN,
    file: `cua-driver-rs-${PIN}-windows-${arm ? "arm64" : "x86_64"}-binary.zip`,
    sha256: arm
      ? "175d7233d53e0fb013babbe951d9e038055d9d1d4c5b48f9f31085b9aba723a6"
      : "2a5851a2e7dc54d9d6704e62326e8e75b877baf9d23bef5449de6c224a411068",
    executableSha256: arm
      ? "0c50f0e9cb7fb60294353a3f8ce703afc894bbb0735aeda26cd5409aa4ca4268"
      : "f02a231cff8fbf4a5fdb95b9eded8c281858e80820871c179d77d1e54c6396d8",
  };
}

export function matchesWindowsExecutable(bytes, release) {
  return createHash("sha256").update(bytes).digest("hex") === release.executableSha256;
}

const FIELDS = {
  list_apps: [],
  list_windows: ["pid", "on_screen_only"],
  get_window_state: ["pid", "window_id", "include_screenshot", "tree_format"],
  click: ["pid", "window_id", "element_token", "delivery_mode"],
};

export function checkWindowsContract(connection, tools) {
  assert.equal(connection.driverVersion, PIN, "unexpected CUA binary version");
  assert.equal(connection.contractVersion, CONTRACT, "unexpected CUA contract version");
  assert.ok(Array.isArray(tools), "missing native tool list");
  for (const [name, fields] of Object.entries(FIELDS)) {
    const matches = tools.filter((tool) => tool?.name === name);
    assert.equal(matches.length, 1, "missing or duplicate native MCP tool " + name);
    const schema = matches[0].inputSchema;
    assert.equal(schema?.type, "object", "wrong input schema for " + name);
    for (const field of fields) assert.ok(schema.properties?.[field], "missing " + name + "." + field);
  }
  const click = tools.find((tool) => tool.name === "click").inputSchema.properties;
  assert.ok(click.delivery_mode.enum?.includes("background"), "background delivery is unavailable");
  const snapshot = tools.find((tool) => tool.name === "get_window_state").inputSchema.properties;
  assert.ok(snapshot.tree_format.enum?.includes("elements"), "structured UIA view is unavailable");
}
