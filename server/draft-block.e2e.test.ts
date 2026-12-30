// Modified for StartupBot; original copyright and license retained.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { removeTempDir } from "./testing/cleanup.ts";

it("edits a bot's draft through a paired client and reads the new wire record", async () => {
  const gates = mkdtempSync(join(tmpdir(), "omb-draft-block-test-"));
  const gate = join(gates, "finish");
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: gate, FAKE_CLAUDE_VERSION: "2.1.270" });
  const api = async (method: string, path: string, body?: unknown, expected = 200, token?: string, revision?: number) => {
    const response = await fetch(fixture.info.url + path, {
      method,
      headers: { "content-type": "application/json", origin: fixture.info.url,
        ...(revision === undefined ? {} : { "If-Match": `"draft-${revision}"` }),
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, `${method} ${path}`).toBe(expected);
    return response.json() as Promise<any>;
  };
  try {
    const { bot } = await api("POST", "/api/bots", { name: "Fixture Writer" }, 201);
    await runControlOmb(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "Synthetic draft only.", "--url", fixture.info.url]);
    let turnToken = "";
    await expect.poll(() => {
      try { turnToken = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")).mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN; }
      catch { return false; }
      return !!turnToken;
    }, { timeout: 15_000 }).toBe(true);
    const { messageId } = await api("POST", "/api/internal/options-card",
      { tool: "show_draft", title: "Fixture article", text: "Initial words." }, 201, turnToken);
    const { credential } = await api("POST", "/api/auth/pairing", { scopes: ["client"], label: "Fixture native phone" });
    const { token } = await api("POST", "/api/pair", { credential, deviceName: "Fixture native phone" });
    expect(typeof token).toBe("string");
    const body = { threadId: bot.threadId, messageId, text: "Bản nháp mới.\nسلام" };
    const receipt = await api("POST", "/api/draft-block", body, 200, token, 0);
    await api("POST", "/api/draft-block", { ...body, text: "Stale mobile edit" }, 412, token, 0);
    expect(receipt).toMatchObject({ ok: true, draftBlock: { botId: bot.id, text: body.text, editedAt: expect.any(Number) } });
    const { messages } = await api("GET", `/api/threads/${bot.threadId}/messages`, undefined, 200, token);
    const saved = messages.find((row: { id: string }) => row.id === messageId);
    expect(saved).toMatchObject({
      text: "Fixture article\n\n" + body.text,
      draftBlock: { botId: bot.id, title: "Fixture article", text: body.text, editedAt: expect.any(Number) },
    });
    await api("POST", "/api/draft-block", { ...body, text: " " }, 400, token);
    const again = await api("GET", `/api/threads/${bot.threadId}/messages`, undefined, 200, token);
    expect(again.messages.find((row: { id: string }) => row.id === messageId)).toEqual(saved);

    const syntheticKey = "ghp_" + "x".repeat(36);
    const reply = await api("POST", "/api/draft-block", { ...body, text: "Fixture credential " + syntheticKey }, 200, token, receipt.draftBlock.editedAt);
    expect(reply.draftBlock.text).not.toContain(syntheticKey);
    expect(JSON.stringify(reply)).not.toContain(syntheticKey);
    const redacted = await api("GET", `/api/threads/${bot.threadId}/messages`, undefined, 200, token);
    expect(redacted.messages.find((row: { id: string }) => row.id === messageId).draftBlock).toEqual(reply.draftBlock);
    writeFileSync(gate, "finish");
  } finally {
    await fixture.close();
    await removeTempDir(gates);
  }
}, 90_000);
