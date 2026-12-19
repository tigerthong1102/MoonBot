// Modified for StartupBot.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { removeTempDir } from "../testing/cleanup.ts";
import { readClaudeAccount } from "./claude-sign-in.ts";

const dir = mkdtempSync(join(tmpdir(), "omb-claude-account-read-"));
afterAll(() => removeTempDir(dir));

/** A CLI that answers `auth status --json` and records every other start (the initialize read) and exits. */
function fakeCli(): { cli: string; starts: () => string[] } {
  const log = join(dir, `starts-${Math.random().toString(36).slice(2)}`);
  const cli = join(dir, `claude-${Math.random().toString(36).slice(2)}`);
  writeFileSync(log, "");
  writeFileSync(cli, `#!/bin/sh\nif [ "$1" = auth ]; then echo auth >> '${log}'; echo '{"loggedIn":true,"email":"a@example.com","authMethod":"claude.ai"}'; exit 0; fi\necho other >> '${log}'\nexit 1\n`);
  chmodSync(cli, 0o755);
  return { cli, starts: () => readFileSync(log, "utf8").split("\n").filter(Boolean) };
}

describe.skipIf(process.platform === "win32")("reading the Claude account", () => {
  it("reads only `auth status` on a small box, starting no engine for the initialize answer", async () => {
    const { cli, starts } = fakeCli();
    const read = await readClaudeAccount({ cli, executable: cli, env: { ...process.env }, small: true });
    expect(read).toEqual({ authenticated: true, account: { email: "a@example.com" } });
    expect(starts()).toEqual(["auth"]);
  });

  it("uses the installed CLI for a personal account on a larger host too", async () => {
    const { cli, starts } = fakeCli();
    const read = await readClaudeAccount({ cli, executable: cli, env: { ...process.env }, small: false });
    expect(read.authenticated).toBe(true);
    expect(starts()).toEqual(["auth"]);
  });
});
