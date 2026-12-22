import { expect, it } from "vitest";
import { inboxAuthorLabel } from "../cloudflare/control-plane/inbox/public/inbox-identities.js";

const t = (key, fields) => [key, ...Object.values(fields ?? {})].join(" ");
const viewer = "owner@example.test";
const source = { author: viewer, body: "@Twin.tigerthong", authorUsername: "tigerthong" };
const label = post => inboxAuthorLabel(post,viewer,true,t);

it("labels human messages with a bare snapshot and only qualified Twin replies with the address", () => {
  expect(label(source)).toBe("tigerthong");
  expect(label({ ...source, twinHandle:"tigerthong" })).toBe("tigerthong");
  expect(label({ author: viewer, botName:"AI Twin", generatedReply:1, twinHandle:"tigerthong" })).toBe("@AITwin.tigerthong");
  expect(label({ author: viewer, botName:"AI Twin", generatedReply:1 })).toBe("personalInbox.generatedAttribution "+viewer);
  expect(label({ author: viewer, botName:"AI Twin", exactReply:1 })).toBe("personalInbox.exactAttribution "+viewer);
  expect(label({ author: viewer, botName:"@Twin.tigerthong" })).toBe("personalInbox.botOwner @Twin.tigerthong "+viewer);
  expect(label({ author: viewer, body:"@Twin.tigerthong" })).toBe(viewer);
});

it("keeps the human handle intact in private chats", () => {
  expect(inboxAuthorLabel({author:"@river"},viewer,false,t)).toBe("@river");
  expect(inboxAuthorLabel(source,viewer,false,t)).toBe("personalInbox.you");
});
