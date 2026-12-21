import { expect, it } from "vitest";
import { draftMission } from "../cloudflare/control-plane/inbox/public/twin-missions.js";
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
