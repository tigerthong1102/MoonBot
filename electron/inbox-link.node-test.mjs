import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { incomingInboxLinks, inboxRoomLink } from "./inbox-link.mjs";

test("startup, open-url and second-instance links open once after the workspace is ready", () => {
  const id = randomUUID(), app = "startupbot://messages/" + id;
  const opened = [];
  let ready = false;
  const links = incomingInboxLinks({ launch:["app",app], ready:()=>ready, open:async room=>opened.push(room), reveal:()=>{} });
  links.deliver();
  assert.deepEqual(opened,[]);
  ready = true;
  links.deliver(); links.deliver();
  assert.deepEqual(opened,[id]);
  assert.ok(links.receive(app));
  assert.ok(["app","openmausbot://messages/"+id].some(links.receive));
  assert.deepEqual(opened,[id,id,id]);
  for (const bad of [null,app+"?accept=1",app+"#join=other",app+"/",app.replace("messages","evil@messages"),"https://example.test/"+id]) {
    assert.equal(inboxRoomLink(bad),null);
    assert.equal(links.receive(bad),false);
  }
});
