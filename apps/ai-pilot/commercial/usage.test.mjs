import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { accountServer } from "./account.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";

test("account usage exposes managed step attribution without content or cross-owner joins", async (t) => {
  const { s, ai } = inferenceFixture();
  const config = {
    admin: "admin",
    origin: "https://stage.example.org",
    owners: ["a", "b", "c"],
    clientToken: "test_fixture",
  };
  const client = {
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (token) => ({ id: token.split("@")[0], email: token }),
  };
  const server = accountServer(s, config, {}, ai, client);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    s.db.close();
  });

  const url = "http://127.0.0.1:" + server.address().port;
  const usageUi = await (await fetch(url + "/usage-ui.js")).text();
  assert.match(usageUi, /Chi tiết sử dụng Managed/);
  for (const asset of ["rate-ui.js", "economics.js"]) {
    const response = await fetch(url + "/" + asset);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/javascript/);
    assert.match(await response.text(), /estimatePeriod/);
  }
  const views = new Map();
  const post = (path, cookie, data = {}) =>
    fetch(url + path, {
      method: "POST",
      headers: { cookie, origin: config.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ view: views.get(cookie), ...data }),
    });
  const login = async (owner) => {
    const cookie = (await post("/login", "", { email: owner + "@example.org", otp: "12345678" })).headers
      .get("set-cookie")
      .split(";")[0];
    const initial = await (await post("/account", cookie)).json();
    views.set(cookie, initial.view);
    return cookie;
  };
  const a = await login("a");
  const b = await login("b");
  const collision = randomUUID();
  const task = randomUUID();
  const held = randomUUID();
  const scheduled = randomUUID();
  const schedule = randomUUID();
  const created = Date.now();
  const grantA = s.current("a").id;
  const grantB = s.current("b").id;

  s.reserve("a", grantA, collision, "openai/gpt-4.1-nano", 1000, 10000);
  s.run(
    "UPDATE requests SET state='settled',cost=?,created=? WHERE owner=? AND id=?",
    300,
    created,
    "a",
    collision,
  );
  s.run("UPDATE usage_details SET input=14,output=3 WHERE owner=? AND requestId=?", "a", collision);
  s.run(
    "INSERT INTO ai_work(owner,task,grantId,kind,budget,stopped) VALUES(?,?,?,?,?,0)",
    "a",
    task,
    grantA,
    "team",
    50000,
  );
  s.run("INSERT INTO ai_steps VALUES(?,?,?,?,?)", "a", task, 0, collision, "chief");

  s.db.exec(`CREATE TABLE ai_schedule_runs(
    owner TEXT NOT NULL,id TEXT NOT NULL,routine TEXT NOT NULL,version INTEGER NOT NULL,due INTEGER NOT NULL,
    claimed INTEGER NOT NULL,status TEXT NOT NULL,output TEXT,finished INTEGER,reconcileAt INTEGER,PRIMARY KEY(owner,id)
  )`);
  s.reserve("a", grantA, scheduled, "openai/gpt-4.1-mini", 800, 10000);
  s.run(
    "INSERT INTO ai_schedule_runs VALUES(?,?,?,?,?,?,'reserved',NULL,NULL,NULL)",
    "a",
    scheduled,
    schedule,
    1,
    created,
    created,
  );
  s.run(
    "UPDATE requests SET state='settled',cost=?,created=? WHERE owner=? AND id=?",
    500,
    created + 2,
    "a",
    scheduled,
  );

  s.reserve("a", grantA, held, "openai/gpt-4.1-mini", 1200, 10000);
  s.run("INSERT INTO ai_rejected_steps VALUES(?,?,?,?,?)", "a", task, 1, held, "salesDesk");
  s.run("UPDATE requests SET created=? WHERE owner=? AND id=?", created + 1, "a", held);

  s.reserve("b", grantB, collision, "openai/gpt-4.1-mini", 1000, 10000);
  s.run(
    "UPDATE requests SET state='settled',cost=?,created=? WHERE owner=? AND id=?",
    700,
    created + 1,
    "b",
    collision,
  );

  const own = await (await post("/account", a)).json();
  const other = await (await post("/account", b)).json();
  assert.equal(own.usage.length, 3);
  assert.deepEqual(
    own.usage.map(({ taskId, kind, step, role }) => ({ taskId, kind, step, role })),
    [
      { taskId: schedule, kind: "routine", step: null, role: "scheduler" },
      { taskId: task, kind: "team", step: 1, role: "salesDesk" },
      { taskId: task, kind: "team", step: 0, role: "chief" },
    ],
  );
  assert.equal(own.usage[0].kind, "routine");
  assert.equal(own.usage[1].state, "held");
  assert.equal(own.usage[1].held, 1200);
  assert.equal(own.usage[1].cost, null);
  assert.equal(own.usage[2].state, "settled");
  assert.equal(own.usage[2].cost, 300);
  assert.equal(own.usage[2].model, "openai/gpt-4.1-nano");
  assert.deepEqual(Object.keys(own.usage[0]).sort(), [
    "cost",
    "created",
    "held",
    "input",
    "kind",
    "model",
    "output",
    "requestId",
    "role",
    "state",
    "step",
    "taskId",
  ]);
  assert.equal(other.usage.length, 1);
  assert.equal(other.usage[0].taskId, collision);
  assert.equal(other.usage[0].kind, "other");
  assert.equal(other.usage[0].model, "openai/gpt-4.1-mini");
  assert.equal(own.usage[2].input, 14);
  assert.equal(own.usage[2].output, 3);
  assert.equal(JSON.stringify(own.usage).includes("content"), false);
  assert.equal(JSON.stringify(own.usage).includes("reply"), false);
});
