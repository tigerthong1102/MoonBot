// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { appendGroupAttribution, groupAccountTags, groupAttribution, inboxAuthorLabel } from "../cloudflare/control-plane/inbox/public/inbox-identities.js";

const viewer = "owner@example.test";
const source = { author:viewer, authorUsername:"river", displayName:"River Lee" };
const label = (post, group=true) => inboxAuthorLabel(post, viewer, group, key => key);

it("prefers public names in direct chats and groups without rewriting an address", () => {
  expect(label(source)).toBe("River Lee");
  expect(label(source,false)).toBe("River Lee");
  expect(label({ ...source, displayName:null })).toBe("@river");
  expect(label({author:"@river"},false)).toBe("@river");
  expect(label({author:viewer},false)).toBe("personalInbox.you");
  expect(label({author:"@river", displayName:"River Lee", body:"@AITwin.else"})).toBe("River Lee");
  expect(label({ ...source, botName:"Scout" })).toBe("Scout");
  expect(label({ ...source, botName:"AI Twin", botId:"bot" })).toBe("AI Twin");
});

it("keeps human and Twin names distinct, including generated and exact replies", () => {
  for (const fields of [{directTwin:"river"},{generatedReply:1,twinHandle:"river"},{exactReply:1}]) {
    const post = {...source,...fields,botName:"AI Twin"};
    expect(label(post)).toBe("@AITwin.river");
    expect(label({...post,twinName:"Moss"})).toBe("Moss");
  }
  expect(label({...source,twinHandle:"river",twinName:"Moss"})).toBe("River Lee");
});

const members = [
  { id:"aaa00001-3333-4222-aaaa-123456789abc", email:viewer, username:"river" },
  { id:"aaa00002-3333-4222-aaaa-123456789abc", email:"@brook", username:"brook" },
];
const t = (_, { bot, owner }) => bot + " · Bot of " + owner;
const attribute = (post, roster=members) => groupAttribution(post, groupAccountTags(roster), t);

it("distinguishes identical nicknames using the roster, including handle-only groups and bot owners", () => {
  const other = { ...source, author:"@brook", authorUsername:"brook" };
  expect(label(source)).toBe(label(other));
  expect(attribute(source).tag).toBe("#AAA00001");
  expect(attribute(other).tag).toBe("#AAA00002");
  expect(attribute({ ...other, author:"@brook", botId:"b", botName:"Scout" })).toMatchObject({
    tag:"#AAA00002", full:"Scout · Bot of @brook",
  });
  expect(attribute({ ...source, generatedReply:1, twinName:"River Lee" }).full).toBe("@AITwin.river");
  expect(attribute({author:"@brook"})).toBeUndefined();
});

it("falls back to verified handles on ambiguous or retired tags and never appends an email", () => {
  const collision = [members[0], { ...members[1], id:"aaa00001-4444-4222-aaaa-123456789abc" }];
  expect(attribute(source, collision).tag).toBe("@river");
  expect(attribute(source, []).tag).toBe("@river");
  expect(attribute({ ...source, authorUsername:null }, [])).toBeUndefined();
  expect(JSON.stringify(attribute({ ...source, authorUsername:null }))).not.toContain(viewer);
});

it("reveals the address by activating the tag and keeps grouped labels out of the tab order", () => {
  const meta = document.createElement("small");
  appendGroupAttribution(meta, attribute(source));
  const button = meta.querySelector("button");
  expect(button.getAttribute("aria-label")).toBe("@river");
  button.click();
  expect(button.textContent).toBe("@river");
  button.click();
  expect(button.textContent).toBe("#AAA00001");
  meta.replaceChildren();
  meta.className = "sr";
  appendGroupAttribution(meta, attribute(source));
  expect(meta.querySelector("button")).toBeNull();
  expect(meta.textContent).toContain("@river");
});
