import { describe, expect, it, vi } from "vitest";

import type { HeadlessClient } from "./client.ts";
import { threadsVerb } from "./fleet.ts";
import type { VerbContext } from "./context.ts";

describe("threads command hints", () => {
  it("preserves a bot name that matches the legacy command alias", async () => {
    const client = {
      json: vi.fn(async () => ({ bots: [{ id: "bot-1", name: "openmausbot", tasks: [] }] })),
    } as unknown as HeadlessClient;
    const ctx = {
      verb: "threads archive",
      positionals: ["openmausbot", "missing-thread"],
      client: async () => client,
    } as VerbContext;

    await expect(threadsVerb(ctx)).rejects.toMatchObject({
      message: "openmausbot has no conversation missing-thread",
      hint: 'startupbot threads list "openmausbot" shows them',
    });
  });
});
