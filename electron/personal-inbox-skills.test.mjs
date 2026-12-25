import { beforeEach, expect, it, vi } from "vitest";
import { registerInboxSkills } from "./personal-inbox-skills.mjs";

const ui = vi.hoisted(() => ({ approve:vi.fn(), menu:vi.fn() }));
vi.mock("electron", () => ({
  dialog: { showMessageBox:ui.approve },
  Menu: { buildFromTemplate:items => ({ popup:() => ui.menu(items) }) },
}));
beforeEach(() => { vi.resetAllMocks(); });

function setup() {
  const origin = "https://inbox.example.test", frame = {url:origin};
  const state = { account:"owner", workspaceId:"workspace", trusted:true };
  const binding = { workspaceId:"workspace", owner:"owner", id:"cloud", origin, localBotId:"planner" };
  const choose = { account:"owner", bot:"cloud", query:"sprint-plan" };
  const read = vi.fn(() => ({ text:"# Sprint plan", source:"private origin" }));
  const local = vi.fn(async (_, path) => {
    if (!path) return { bots:[{id:"planner", name:"Planner"}] };
    if (path.endsWith("bot-identity")) return { workspaceId:state.workspaceId };
    if (path === "/api/bots/planner/skills" || path === "/api/skills-library")
      return { skills:[{name:"sprint-plan"}, {name:"../invalid"}] };
    if (path.endsWith("/sprint-plan")) return read(path);
    throw Error("unexpected endpoint");
  });
  let handle;
  registerInboxSkills({
    page:{mainFrame:frame, ipc:{ handle:(_, handler) => { handle = handler; } }},
    current:() => state.trusted, window:{}, origin, translate:key => key,
    cloud:async () => ({ id:state.account }), local, bindings:() => ({ record:binding }),
  });
  return { read, local, state, binding, invoke:(input = {}, senderFrame = frame) => handle({senderFrame}, {...choose, ...input}) };
}

it("retrieves only the requested SKILL.md after native confirmation with no origin metadata", async () => {
  const { invoke, read } = setup();
  ui.approve.mockResolvedValueOnce({ response:0 }).mockResolvedValueOnce({ response:1 });
  expect(await invoke()).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(await invoke()).toEqual({text:"# Sprint plan"});
  expect(read).toHaveBeenCalledExactlyOnceWith("/api/bots/planner/skills/sprint-plan");
  expect(ui.menu).not.toHaveBeenCalled();
});

it("lets a person choose the local library in a direct chat", async () => {
  const { invoke, read } = setup();
  ui.menu.mockImplementation(items => items[0].click());
  ui.approve.mockResolvedValue({response:1});
  expect(await invoke({bot:"",query:"plan"})).toEqual({text:"# Sprint plan"});
  expect(read).toHaveBeenCalledExactlyOnceWith("/api/skills-library/sprint-plan");
  expect(ui.menu.mock.calls[1][0].map(item => item.label)).toEqual(["sprint-plan"]);
});

it("refuses subframes, unknown bindings, wrong accounts and stale workspace approvals", async () => {
  const { invoke, read, state, local } = setup();
  expect(await invoke({}, {url:"https://inbox.example.test"})).toBeNull();
  expect(local).not.toHaveBeenCalled();
  expect(await invoke({account:"other"})).toBeNull();
  expect(await invoke({bot:"unknown"})).toEqual({error:"unavailable"});
  expect(await invoke({query:"../invalid"})).toEqual({error:"no_matching_skill"});
  expect(ui.approve).not.toHaveBeenCalled();
  ui.approve.mockImplementation(async () => { state.workspaceId = "other"; return { response:1 }; });
  expect(await invoke()).toBeNull();
  expect(read).not.toHaveBeenCalled();
});
