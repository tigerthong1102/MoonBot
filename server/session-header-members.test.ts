import { expect, it } from "vitest";
import { readJsonObjectMembers } from "./session-header-members.ts";

const wanted = new Set(["cwd", "sessionId"]);

it("returns only requested top-level values, including escaped and repeated keys", () => {
  const line = String.raw` {"cwd":"/old","message":{"cwd":"other","text":"\\\""},"c\u0077d":"/new","sessionId":"abc","x":[null,true,false,0,-2.1e-3]} `;
  expect(readJsonObjectMembers(line, wanted)).toEqual(new Map([["cwd", '"/new"'], ["sessionId", '"abc"']]));
});

it("scans deeply nested but bounded fields without recursion", () => {
  const deep = "[".repeat(20_000) + "0" + "]".repeat(20_000);
  expect(readJsonObjectMembers('{"cwd":"ok","x":' + deep + '}', wanted)).toEqual(new Map([["cwd", '"ok"']]));
  expect(readJsonObjectMembers('{"cwd":"ok","x":' + deep.slice(1) + '}', wanted)).toBeNull();
});

it("refuses incomplete objects, bad strings and malformed numbers", () => {
  for (const line of ['[]', '{}{}', '{"cwd":"ok",}', '{"a":1e}', '{"a":-.1}', '{"x":1.}', '{"x":+5}', '{"x":"\n"}', '{"x":1', '{"a":{"b":[] "c":1}}']) {
    expect(readJsonObjectMembers(line, wanted), line).toBeNull();
  }
});
