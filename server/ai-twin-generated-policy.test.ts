import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { addHeldSecretScrubber } from "../shared/redact.ts";
import { generatedTwinRoute, generatedTwinPath } from "./routes/ai-twin-generated.ts";

it("withholds a generated reply when the question becomes protected after dispatch", async () => {
  const id = randomUUID(), question = "How is synthetic-fixture-project progressing?";
  const instance = { driverKind: "openai-compat", isolatedTextOrigin: "https://fixture.invalid" };
  let remove = () => {}, sent = false;
  const route = generatedTwinRoute({
    choices: () => [], getTwin: () => ({ id, revision: 1, paused: false }),
    blocked: () => false, assertUnattended: () => {},
    selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance,
      generateText: async (_prompt: string, options: { beforeRequest: () => void }) => {
        options.beforeRequest();
        sent = true;
        remove = addHeldSecretScrubber(text => text.replaceAll("synthetic-fixture-project", "[held]"));
        return "General fixture answer.";
      },
    }) },
  } as unknown as Parameters<typeof generatedTwinRoute>[0]);
  let result: { status: number; body: { provider?: { key: string } } } | undefined;
  async function invoke(method: string, key?: string) {
    await route({
      method, url: new URL(generatedTwinPath, "http://localhost"),
      req: { headers: { "content-type": "application/json", "x-openmausbot-desktop-owner": "fixture" } },
      res: Object.assign(new EventEmitter(), { setHeader: () => {} }),
      auth: { kind: "loopback", desktopOwner: true },
      readBody: async () => ({ id, revision: 1, key, job: randomUUID(), question, useProvider: true }),
      json: (_res: unknown, status: number, body: NonNullable<typeof result>["body"]) => { result = { status, body }; },
    } as unknown as Parameters<typeof route>[0]);
    return result;
  }
  try {
    const current = await invoke("GET");
    let inspected = false;
    const clear = addHeldSecretScrubber(text => {
      if (text.includes(question)) inspected = true;
      return text.replaceAll(question, "[held]");
    });
    try {
      expect(await invoke("POST", randomUUID())).toEqual({ status: 409, body: { error: "generated_unavailable" } });
      expect(inspected).toBe(false);
      expect(await invoke("POST", current!.body.provider!.key)).toEqual({ status: 409, body: { error: "generated_unavailable" } });
      expect(inspected).toBe(true);
      expect(sent).toBe(false);
    } finally { clear(); }
    const reply = await invoke("POST", current!.body.provider!.key);
    expect(sent).toBe(true);
    expect(reply).toEqual({ status: 409, body: { error: "generated_unavailable" } });
  } finally { remove(); }
});
