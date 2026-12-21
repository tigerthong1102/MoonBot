// Modified for StartupBot.
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { spawnCli } from "../procs.ts";
import { retiredGitCredentialRoute } from "./git-credential.ts";
import { provideGithubSignIn } from "./token.ts";

const signIn = () => {
  const token = vi.fn(async () => "synthetic-server-only");
  provideGithubSignIn({ signedIn: () => true, token, reportAuthFailure: () => {} });
  return token;
};
afterEach(() => provideGithubSignIn(null));

it("the retired loopback route never reads or returns the connected owner's credential", async () => {
  const token = signIn();
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    void retiredGitCredentialRoute({ req, res, path: url.pathname, url, method: req.method!, auth: { kind: "loopback", scopes: [] }, json, readBody });
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const path = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/github/git-credential`;
    for (const method of ["GET", "POST"]) {
      const reply = await fetch(path, { method, headers: { "x-omb-git-credential": "retired-fixture-grant" } });
      expect(reply.status).toBe(410);
      expect(reply.headers.get("cache-control")).toBe("no-store");
      expect(await reply.text()).toBe("Git credential export is unavailable.\n");
    }
    expect(token).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

it("preserves the unboxed bot's independent Git configuration without adding an application credential", async () => {
  const token = signIn();
  const home = mkdtempSync(join(tmpdir(), "git-config-isolation-"));
  try {
    const env = {
      PATH: process.env.PATH, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(home, "empty"), GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_PARAMETERS: "'credential.https://github.com.helper=fixture-os-helper'",
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    };
    const child = spawnCli("git", ["config", "--get-all", "credential.https://github.com.helper"], { env, cwd: home, stdio: "pipe" }, "bot");
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    expect((await once(child, "close"))[0]).toBe(0);
    expect(output.trim()).toBe("fixture-os-helper");
    expect(token).not.toHaveBeenCalled();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
