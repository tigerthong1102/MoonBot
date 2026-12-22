import { expect, it } from "vitest";
import { inboxAuthorLabel } from "../cloudflare/control-plane/inbox/public/inbox-identities.js";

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
