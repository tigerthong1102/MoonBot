// Modified for StartupBot; original copyright and license retained.
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("moves only an existing paired bot thread between existing same-bot folders", async () => {
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE: "hang" });
  const api = async (method: string, path: string, body?: unknown, expected = 200, token?: string) => {
    const response = await fetch(fixture.info.url + path, {
      method,
      headers: { "content-type": "application/json", origin: fixture.info.url,
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, `${method} ${path}`).toBe(expected);
    return response.json() as Promise<any>;
  };
  try {
    const { bot } = await api("POST", "/api/bots", { name: "Fixture writer" }, 201);
    const { bot: sibling } = await api("POST", "/api/bots", { name: "Fixture sibling" }, 201);
    const { project } = await api("POST", `/api/bots/${bot.id}/projects`, { name: "Reports" }, 201);
    const { project: foreign } = await api("POST", `/api/bots/${sibling.id}/projects`, { name: "Private to sibling" }, 201);
    const { project: gone } = await api("POST", `/api/bots/${bot.id}/projects`, { name: "Removed" }, 201);
    const { task } = await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Keep original title" }, 201);
    await api("DELETE", `/api/bots/${bot.id}/projects/${gone.id}`);
    const { credential } = await api("POST", "/api/auth/pairing", { scopes: ["client"], label: "Fixture native phone" });
    const { token } = await api("POST", "/api/pair", { credential, deviceName: "Fixture native phone" });
    expect(typeof token).toBe("string");
    const route = `/api/bots/${bot.id}/tasks/${task.threadId}`;
    const read = async () => {
      const fleet = await api("GET", "/api/bots?messages=0", undefined, 200, token);
      return fleet.bots.find((row: { id: string }) => row.id === bot.id).tasks.find((row: { threadId: string }) => row.threadId === task.threadId);
    };
    const before = await read();
    const moved = await api("PATCH", route, { projectId: project.id }, 200, token);
    expect(moved.folderMove).toStrictEqual({ botId: bot.id, threadId: task.threadId, projectId: project.id });
    expect(moved.task).toMatchObject({ threadId: task.threadId, title: task.title, projectId: project.id });
    expect(await read()).toMatchObject({ threadId: task.threadId, title: before.title, projectId: project.id,
      modelSelection: before.modelSelection });
    await api("PATCH", route, { projectId: foreign.id }, 400, token);
    await api("PATCH", route, { projectId: gone.id }, 400, token);
    await api("PATCH", `/api/bots/${sibling.id}/tasks/${task.threadId}`, { projectId: foreign.id }, 404, token);
    await api("POST", `/api/bots/${bot.id}/projects`, { name: "Not allowed" }, 403, token);
    await api("PATCH", `/api/bots/${bot.id}/projects/order`, { projectIds: [project.id] }, 403, token);
    expect((await read()).projectId).toBe(project.id);
    const unfiled = await api("PATCH", route, { projectId: null }, 200, token);
    expect(unfiled.folderMove).toStrictEqual({ botId: bot.id, threadId: task.threadId, projectId: null });
    expect(unfiled.task.projectId).toBeUndefined();
    const after = await read();
    expect(after.projectId).toBeUndefined();
    expect(after).toMatchObject({ threadId: before.threadId, title: before.title, modelSelection: before.modelSelection });
  } finally {
    await fixture.close();
  }
}, hostTimeout(60_000));
