import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { createRoutineQuestionBridge } from "./twin-routine-question.mjs";

function scenario() {
  let row,
    release,
    available = true,
    clock = 1000;
  const actions = [],
    answers = [];
  const bridge = createRoutineQuestionBridge({
    context: async () => ({
      owner: "owner",
      current: () => true,
      local: async (input) => {
        if (!available) throw Error("paused");
        if (input.picked !== undefined) answers.push(input);
        return {
          id: "receipt",
          question: "Which fixture?",
          choices: ["A", "B"],
        };
      },
      inbox: async (route, input) => {
        if (route === "rooms")
          return {
            rooms: [
              {
                id: "room",
                routineSeat: "stamp",
                title: "Room",
                kind: "group",
                state: "active",
              },
            ],
          };
        if (route === "rooms/room")
          return { members: [{ id: "peer", email: "p@example.test" }] };
        actions.push(input.action);
        if (input.action === "open")
          return {
            ...(row = {
              id: input.id,
              owner: input.owner,
              peer: input.peer,
              post: 34,
              expires: input.expires,
              reply: null,
              picked: null,
            }),
          };
        if (input.action === "read") return row;
        if (input.action === "cancel") return { ok: true };
        throw Error("unexpected request");
      },
    }),
    approve: async (_ctx, details) =>
      details.email === "p@example.test" &&
      details.question === "Which fixture?",
    now: () => clock,
    wait: () =>
      new Promise((r) => {
        release = r;
      }),
  });
  return {
    bridge,
    shareId: () => row.id,
    actions,
    answers,
    answer: (fields) => Object.assign(row, fields),
    pause: () => {
      available = false;
    },
    expire: () => {
      clock += 300001;
    },
    advance: async () => {
      release();
      await tick();
    },
  };
}
test("only an exact live offered choice reaches the original routine", async () => {
  const s = scenario();
  assert.equal(await s.bridge.share("routine", "owner", "room", "peer"), true);
  s.answer({ reply: 35, picked: 1 });
  await s.advance();
  assert.deepEqual(s.answers, [
    { routine: "routine", id: "receipt", picked: 1 },
  ]);
});
for (const reason of ["pause", "expiry", "wrong-post", "wrong-peer", "stop"])
  test("revokes or ignores stale answer on " + reason, async () => {
    const s = scenario();
    await s.bridge.share("routine", "owner", "room", "peer");
    s.answer({
      reply: 35,
      picked: 1,
      ...(reason === "wrong-post"
        ? { post: 33 }
        : reason === "wrong-peer"
          ? { peer: "other" }
          : {}),
    });
    if (reason === "pause") s.pause();
    if (reason === "expiry") s.expire();
    if (reason === "stop") await s.bridge.stop();
    await s.advance();
    assert.deepEqual(s.answers, []);
    assert.ok(s.actions.includes("cancel"));
  });

test("a new share of the same live question uses a fresh Inbox receipt", async () => {
  const s = scenario();
  await s.bridge.share("routine", "owner", "room", "peer");
  const old = s.shareId();
  await s.bridge.stop();
  await s.bridge.share("routine", "owner", "room", "peer");
  assert.notEqual(s.shareId(), old);
  s.answer({ reply: 35, picked: 1 });
  await s.advance();
  assert.deepEqual(s.answers, [
    { routine: "routine", id: "receipt", picked: 1 },
  ]);
});
