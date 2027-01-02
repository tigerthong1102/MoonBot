import { expect, it } from "vitest";
import { configStatusFromFrame, type ConfigStatusFrame } from "./config-status-frame";

const baseFrame: ConfigStatusFrame = {
  composio: { configured: false }, box: { configured: false }, vps: { configured: false, sshAlias: "" },
  rooms: { turnTimeoutMinutes: 10 }, localVm: { mode: "shared", maxInstances: 1 },
};

it("keeps person-paused bots and departments through a config broadcast", () => {
  const frame = { ...baseFrame, pausedByPerson: { bots: ["ada"], departments: ["Sales"] }, heldBots: ["ada", "bo"] };
  expect(configStatusFromFrame(frame)).toMatchObject({ pausedByPerson: frame.pausedByPerson, heldBots: frame.heldBots });
});

it("keeps empty pause lists after the person resumes the last bot or department", () => {
  const frame = { ...baseFrame, pausedByPerson: { bots: [], departments: [] }, heldBots: [] };
  expect(configStatusFromFrame(frame)).toMatchObject({ pausedByPerson: frame.pausedByPerson, heldBots: [] });
});

it("leaves older servers' missing pause fields absent and keeps plan pauses separate", () => {
  const config = configStatusFromFrame({ ...baseFrame, awakeLimit: 3, pausedBots: ["plan-limited"] });
  expect(config).not.toHaveProperty("pausedByPerson");
  expect(config).not.toHaveProperty("heldBots");
  expect(config).toMatchObject({ awakeLimit: 3, pausedBots: ["plan-limited"] });
});

it("keeps the last room limit when a frame omits room settings and accepts an explicit reset", () => {
  const held = configStatusFromFrame(baseFrame);
  const partial = configStatusFromFrame({ ...baseFrame, rooms: undefined }, held);
  expect(partial.rooms).toEqual({ turnTimeoutMinutes: 10 });
  expect(configStatusFromFrame({ ...baseFrame, rooms: { turnTimeoutMinutes: 5 } }, partial).rooms)
    .toEqual({ turnTimeoutMinutes: 5 });
});

it("keeps a live privacy update with room settings, not a previous workspace's values", () => {
  const privacy = { usageData: false, dailyCheckin: false, offTheGrid: true };
  const team = { id: "first", name: "First" };
  const live = configStatusFromFrame({ ...baseFrame, team, privacy, rooms: { turnTimeoutMinutes: 30 } });
  expect(live.privacy).toEqual(privacy);
  const partial = configStatusFromFrame({ ...baseFrame, team, rooms: undefined }, live);
  expect(partial.privacy).toEqual(privacy);
  expect(partial.rooms).toEqual({ turnTimeoutMinutes: 30 });
  const next = configStatusFromFrame({ ...baseFrame, team: { id: "second", name: "Second" }, rooms: undefined }, live);
  expect(next.privacy).toBeUndefined();
  expect(next.rooms).toBeUndefined();
});

it("does not carry omitted workspace fields across teams or cloud boundaries", () => {
  const team = { id: "one", name: "First" };
  const place = {
    signIn: { admins: ["fixture@example.invalid"], members: [] },
    membership: { authority: "local", pairingCodes: true }, safetyFloor: { enabled: true },
    botLimit: 3, planTurns: { running: 1, waiting: 2 },
  };
  const threadTitles = { model: null, followUp: false, instances: ["first"] };
  const previous = { ...configStatusFromFrame({ ...baseFrame, cloudHome: true, team }), ...place, threadTitles };
  const partial = { ...baseFrame, cloudHome: true, team, rooms: undefined };
  expect(configStatusFromFrame(partial, previous)).toMatchObject({ ...place, threadTitles, rooms: baseFrame.rooms });
  for (const frame of [{ ...partial, team: { id: "two", name: "Second" } }, { ...partial, cloudHome: false }]) {
    const current = configStatusFromFrame(frame, previous);
    for (const key of Object.keys(place)) expect(current).not.toHaveProperty(key);
    expect(current.threadTitles).toBeUndefined();
    expect(current.rooms).toBeUndefined();
  }
});
