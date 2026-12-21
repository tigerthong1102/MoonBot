import { expect, it } from "vitest";
import { resolvePreferences, roomScope } from "../cloudflare/control-plane/inbox/public/inbox-preferences.js";

const host = { readingSize: "xl", readingWidth: "wide", readingPaper: "on" };
const team = roomScope({ id: "team", afterSeq: 4 });

it("keeps group and direct chat defaults independent of app preferences", () => {
  const records = new Map([
    ["direct", { size: "small", paper: "plain" }],
    ["group", { column: "full", snippets: "hide", paper: "photo" }],
  ]);
  expect(resolvePreferences(records, "group", team, host)).toEqual({
    size: "xl", column: "full", snippets: "hide", paper: "photo", photo: "group",
  });
  expect(resolvePreferences(records, "direct", roomScope({ id: "alex" }), host)).toEqual({
    size: "small", column: "wide", snippets: "show", paper: "plain", photo: "",
  });
  expect(resolvePreferences(records, undefined, undefined, host)).toMatchObject({
    size: "xl", column: "wide", snippets: "show", paper: "host",
  });
});

it("inherits each setting separately and resets only the selected conversation", () => {
  const records = new Map([
    ["group", { size: "xxl", paper: "photo", snippets: "hide" }],
    [team, { size: "medium", snippets: "show" }],
  ]);
  const current = () => resolvePreferences(records, "group", team, host);
  expect(current()).toMatchObject({ size: "medium", photo: "group", snippets: "show" });
  records.set(team, { paper: "photo" });
  expect(current()).toMatchObject({ size: "xxl", photo: team, snippets: "hide" });
  records.set("group", { paper: "blue" });
  expect(current()).toMatchObject({ size: "xl", photo: team });
  records.delete(team);
  expect(current()).toMatchObject({ paper: "blue", photo: "" });
  records.delete("group");
  expect(current()).toMatchObject({ paper: "host", photo: "" });
});

it("does not reuse a room's photo or preview exception after membership changes", () => {
  const records = new Map([
    ["group", { snippets: "hide" }],
    [team, { paper: "photo", snippets: "show" }],
  ]);
  for (const room of [{ id: "other", afterSeq: 4 }, { id: "team", afterSeq: 12 }]) {
    expect(resolvePreferences(records, "group", roomScope(room), {})).toEqual({
      size: "", column: "", paper: "", photo: "", snippets: "hide",
    });
  }
});
