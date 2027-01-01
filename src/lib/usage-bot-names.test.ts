import { expect, it } from "vitest";
import { usageBotNames } from "./usage-bot-names";

it("keeps archived caps identifiable without renumbering active bots or listing private bots", () => {
  const bots = [
    { id: "b", name: "Research", hidden: true },
    { id: "c", name: "Research" },
    { id: "a", name: "Research", hidden: true },
    { id: "private", name: "Research", hidden: true },
    { id: "cloud:one", name: "Research", hidden: true },
  ];
  expect([...usageBotNames(bots)]).toEqual([["c", "Research"]]);
  expect([...usageBotNames(bots, "archived")]).toEqual([["a", "Research · #1"], ["b", "Research · #2"]]);
  expect([...usageBotNames(bots)]).toEqual([["c", "Research"]]);
});
