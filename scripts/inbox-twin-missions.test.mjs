// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { draftMission, installTwinMissions } from "../cloudflare/control-plane/inbox/public/twin-missions.js";
import { contactTarget } from "../cloudflare/control-plane/inbox/public/inbox-search.js";
import { inboxAuthorLabel } from "../cloudflare/control-plane/inbox/public/inbox-identities.js";

const label = (key) => key;

it("keeps human handles, email and Twin addresses distinct", () => {
  expect(contactTarget("Alex")).toBe("@Alex");
  expect(contactTarget("alex@example.test")).toBe("alex@example.test");
  expect(contactTarget("@Twin.Alex")).toBe("@AITwin.alex");
  expect(contactTarget("AITwin.Alex")).toBe("@AITwin.alex");
  expect(inboxAuthorLabel({ directTwin: "alex", botName: "AI Twin" }, "a", false, label)).toBe("@AITwin.alex");
});

it("previews a single reviewed recipient and separates an owner's instruction from outgoing text", () => {
  expect(
    draftMission(
      "@AITwin.coach ask player+1@example.test to play football this afternoon. What time? Taxi or bus? Tickets?",
      label,
    ),
  ).toEqual({
    target: "player+1@example.test",
    message: "taskToday",
    followups: ["taskWhen", "taskTransport", "taskTicket"],
  });
  expect(draftMission("Ask @sam if Friday works", label)).toEqual({
    target: "@sam",
    message: "Would Friday work for you?",
    followups: [],
  });
  expect(draftMission("Ask @sam “Can we meet?” then “Is 5 OK?”", label)).toEqual({
    target: "@sam",
    message: "Can we meet?",
    followups: ["Is 5 OK?"],
  });
  expect(draftMission("Ask @sam and @alex to meet", label)).toEqual({ target: "", message: "", followups: [] });
  expect(draftMission("@sam\nFirst question?\nSecond question?", label)).toEqual({
    target: "@sam",
    message: "First question?",
    followups: ["Second question?"],
  });
});

it("keeps addresses readable in a right-to-left approval dialog without changing message direction", async () => {
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const home = node("button", "");
  const attention = node("button", "");
  const twin = installTwinMissions({
    me: () => ({ id: 1, username: "demo" }),
    el: (id) => (id === "my-twin" ? home : attention),
    api: async () => ({ enabled: true, missions: "free" }),
    t: label,
    node,
    button: (text, action) => Object.assign(node("button", text), { onclick: action }),
    run: (callback) => callback,
  });
  const original = document.body.dir;
  try {
    document.body.dir = "rtl";
    await twin.open('@alex "مرحبًا"');
    const dialog = document.querySelector("#twin-mission");
    dialog.querySelector("section > button").click();
    const recipient = dialog.querySelector('input[name="recipient"]');
    expect(recipient.value).toBe("@alex");
    expect(recipient.dir).toBe("ltr");
    expect(dialog.querySelector("#twin-mission-title").dir).toBe("ltr");
    expect(dialog.querySelector('textarea[name="message"]').dir).toBe("auto");
  } finally {
    document.querySelector("#twin-mission")?.remove();
    document.body.dir = original;
  }
});
