import { expect, it } from "vitest";
import { createInboxAuthority } from "./ai-twin-inbox-authority.ts";
import { fixtureProof } from "./testing/twin-inbox-proof.ts";

it("accepts Electron main proofs only once, on the intended utility boot, method, route and body", async () => {
  const modulePath = "../electron/twin-inbox-authority.mjs";
  const { startInboxAuthority, inboxProof } = await import(modulePath);
  const first = createInboxAuthority(), second = createInboxAuthority();
  const proc = { postMessage: first.receive }, next = { postMessage: second.receive };
  startInboxAuthority(proc);
  startInboxAuthority(next);
  const path = "/api/ai-twin/inbox-generated", body = { question: "fixture" };
  const choices = path + "?release=choices";
  const chooserProof = inboxProof(proc, choices)["x-twin-inbox-proof"];
  expect(first.consume(chooserProof, "GET", path, null)).toBe(false);
  expect(first.consume(chooserProof, "GET", choices, null)).toBe(true);
  expect(first.consume(chooserProof, "GET", choices, null)).toBe(false);
  expect(() => inboxProof(proc, choices, body)).toThrow();
  expect(() => inboxProof(proc, choices + "&all=true")).toThrow();
  const proof = inboxProof(proc, path, body)["x-twin-inbox-proof"];
  expect(second.consume(proof, "POST", path, body)).toBe(false);
  expect(first.consume(proof, "GET", path, body)).toBe(false);
  expect(first.consume(proof, "POST", path + "?release=choices", body)).toBe(false);
  expect(first.consume(proof, "POST", path, { question: "changed" })).toBe(false);
  expect(first.consume(proof, "POST", path, body)).toBe(true);
  expect(first.consume(proof, "POST", path, body)).toBe(false);
});

it("rejects expired and overlong proofs and ignores replacement keys", () => {
  const authority = createInboxAuthority(), key = "a".repeat(43), path = "/api/ai-twin/inbox-generated";
  authority.receive({ type: "openmausbot:twin-inbox-key", key });
  authority.receive({ type: "openmausbot:twin-inbox-key", key: "b".repeat(43) });
  for (const expires of [Date.now() - 1, Date.now() + 60000])
    expect(authority.consume(fixtureProof(key, "GET", path, null, expires), "GET", path, null)).toBe(false);
  expect(authority.consume(fixtureProof(key, "GET", path, null), "GET", path, null)).toBe(true);
});
