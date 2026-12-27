import {expect, it} from "vitest";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";
import {changeReview, emptyReview, REVIEW_PATH} from "../../shared/workspace-review.ts";

it("mobile uses the verified account and rejects stale revisions and foreign account fields", async () => {
  const fixture = await startMobileFixture();
  try {
    const states = new Map();
    fixture.settings.browserTranscripts = { workspaceReview(owner, change) {
      if (!states.has(owner)) states.set(owner, emptyReview());
      if (!change) return {status:200,review:states.get(owner)};
      const result = changeReview(states.get(owner),change);
      if (result.status === 200) states.set(owner,result.review);
      return result;
    }};
    const login = async name => {
      const email = name+"@example.test";
      await fixture.call("/code",null,{email});
      const response = await fixture.call("/login",null,{client:"companion",desktopDrafts:"deny",email,otp:"12345678"});
      return (await response.json()).token;
    };
    const call = (token, data) => fetch(fixture.url+REVIEW_PATH, {
      headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      ...(data && {method:"POST",body:JSON.stringify(data)}),
    });
    const a = await login("alice"), b = await login("bob");
    const initial = await call(a);
    expect(initial.status).toBe(200);
    const change = {...await initial.json(),notes:[{id:crypto.randomUUID(),text:"Private review",done:false}]};
    expect((await call(a,{...change,account:"bob"})).status).toBe(422);
    expect((await call(a,change)).status).toBe(200);
    expect((await call(a,change)).status).toBe(409);
    expect((await (await call(a)).json()).notes).toEqual(change.notes);
    expect((await (await call(b)).json()).notes).toEqual([]);
    expect((await call("expired")).status).toBe(401);
    fixture.settings.reviewAccounts = true;
    expect((await call(b)).status).toBe(503);
  } finally { await fixture.close(); }
});
