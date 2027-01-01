import { createServer } from "node:http";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { fixtureApi } from "../scripts/testing/preview-fixture.ts";
import { readUsage } from "./usage-ledger.ts";
import { openSse, type SseRecorder } from "./testing/sse.ts";

it("runs independent ballots, the optional critique and the chair from a real room send", async ({ onTestFinished }) => {
  const models = ["gpt-council", "claude-council", "grok-council"];
  const calls: Array<{ model: string; prompt: string }> = [];
  let onBallot: (() => Promise<unknown>) | undefined;
  let editInFlight: Promise<unknown> | undefined;
  let metered = true;
  let firstUnmeteredRequests: typeof calls | undefined;
  const provider = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [...models, "claude-second", "custom-text"].map(id => ({ id })) }));
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages[0].content;
    const stage = prompt.includes("Chair this council") ? "final" : prompt.includes("Critique the arguments") ? "critique" : "ballot";
    calls.push({ model: body.model, prompt });
    if (onBallot && prompt.includes("Hold checkpoint")) {
      editInFlight ??= onBallot();
      await editInFlight;
    }
    if (!metered && !firstUnmeteredRequests) firstUnmeteredRequests = calls.filter(call => call.prompt.includes("Unmetered fixture"));
    res.end(JSON.stringify({ model: body.model, usage: metered ? { prompt_tokens: 10, completion_tokens: 5 } : undefined,
      choices: [{ message: { content: `${stage} from ${body.model}` }, finish_reason: "stop" }] }));
  });
  await new Promise<void>(r => provider.listen(0, "127.0.0.1", r));
  onTestFinished(async () => {
    const closed = new Promise<void>(resolve => provider.close(() => resolve()));
    provider.closeAllConnections();
    await closed;
  });
  const address = provider.address();
  if (!address || typeof address === "string") throw new Error("missing fixture port");
  const host = await launchVerificationServer();
  const api = fixtureApi(host.info.url, { headers: { origin: host.info.url } });
  let events: SseRecorder | undefined;
  try {
    await api("PUT", "/api/config", { openaiCompat: { url: `http://127.0.0.1:${address.port}/v1`, key: "fixture", model: models[0] }, instances: { openaiCompat: { driver: "openai-compat" } } });
    const ids: string[] = [];
    for (const model of models) {
      const { bot } = await api("POST", "/api/bots", { name: model, modelSelection: { instanceId: "openaiCompat", model } });
      ids.push(bot.id);
    }
    const { group } = await api("POST", "/api/groups", { name: "Council fixture", memberIds: ids, defaultResponder: { kind: "member", botId: ids[0] } });
    await api("PATCH", `/api/groups/${group.id}/setup`, { action: "complete", cwd: null, bulletin: "", defaultResponder: { kind: "member", botId: ids[0] } });
    expect(group.councilAvailable).toBe(true);
    expect(group.kenBoardAvailable).toBe(true);
    expect(group.kenBoardState).toBe("none");
    const { code } = await api("POST", "/api/auth/pairing", { scopes: ["client"] });
    const { token } = await api("POST", "/api/auth/pair", { code, label: "Council phone fixture" });
    expect(token).toContain("omb_");
    const phone = fixtureApi(host.info.url, { headers: { origin: host.info.url, authorization: `Bearer ${token}` } });
    let sequence = 0;
    const send = (text: string) => phone("POST", `/api/groups/${group.id}/messages`, {
      text, threadId: group.threadId, sendId: `native_council_fixture_${++sequence}`,
    });
    await send('/council Review this <attached-file path="fixture-private" name="file" />');
    await expect.poll(async () => (await api("GET", `/api/threads/${group.threadId}/messages`)).messages.some(
      (row: { tool?: { name: string } }) => row.tool?.name.includes("accepts text only"),
    )).toBe(true);
    expect(calls).toHaveLength(0);
    events = await openSse(`${host.info.url}/api/events`, { origin: host.info.url });
    const councilStart = new Date();
    const briefPath = "/api/groups/" + group.id + "/tasks/" + group.threadId;
    const owner = await api("PATCH", briefPath, { kenBrief: { at: 0, progress: "Plan D", blocker: "Dock not available", next: "Verify shift" } });
    await send("/council --critique Should we launch?");
    const transcript = async () => (await api("GET", `/api/threads/${group.threadId}/messages`)).messages as Array<{ tool?: { name?: string }; text?: string }>;
    await expect.poll(async () => {
      const reply = (await transcript()).find(m => m.tool?.name?.includes("did not finish") || m.tool?.name?.includes("Add active room bots") || m.text?.includes("Chair’s synthesis"));
      return reply?.tool?.name ?? (reply ? "synthesized" : "pending");
    }, { timeout: 10000 }).toBe("synthesized");
    const done = await events.until(frame => frame.kind === "group" && frame.group.id === group.id && !frame.group.working && frame.group.usage?.turns === 7);
    expect(done.group.usage).toMatchObject({ input: 70, output: 35, turns: 7 });
    const councilRows = readUsage(host.info.dataDir, { from: councilStart, to: new Date() })
      .filter(row => row.model.endsWith("-council"));
    expect(councilRows).toHaveLength(7);
    expect(calls).toHaveLength(7);
    expect(calls.every(c => c.prompt.includes("Read taskStatus first") && c.prompt.includes("Dock not available"))).toBe(true);
    expect(calls.every(c => c.prompt.includes("changes in restricted balances") && c.prompt.includes("unexplained residual") && c.prompt.includes("missing evidence"))).toBe(true);
    expect(councilRows.every(row => row.threadId === group.threadId && row.usageId)).toBe(true);
    expect(new Set(councilRows.map(row => row.usageId)).size).toBe(7);
    const ballots = calls.filter(c => c.prompt.includes("Give your independent answer"));
    expect(ballots.map(c => c.model).sort()).toEqual([...models].sort());
    expect(ballots.every(c => !c.prompt.includes("ballot from"))).toBe(true);
    const critiques = calls.filter(c => c.prompt.includes("Critique the arguments"));
    expect(critiques).toHaveLength(3);
    expect(critiques.every(c => models.every(m => c.prompt.includes("ballot from " + m)))).toBe(true);
    const chair = calls.find(c => c.prompt.includes("Chair this council"))!;
    expect(chair.model).toBe(models[0]);
    expect(models.every(m => chair.prompt.includes("critique from " + m))).toBe(true);
    await api("PATCH", briefPath, { kenBrief: { ...owner.task.kenBrief, blocker: "Permit pending" } });
    await send("/council Another question");
    await expect.poll(() => calls.filter(c => c.prompt.includes("Chair this council")).length, { timeout: 15000 }).toBe(2);
    expect(calls.filter(c => c.prompt.includes("Critique the arguments"))).toHaveLength(3);
    const messages = async (): Promise<Array<{ id: string; replyToId?: string; text?: string; tool?: { name?: string } }>> =>
      (await api("GET", `/api/threads/${group.threadId}/messages`)).messages;
    await expect.poll(async () => (await messages()).filter(m => m.text?.includes("Chair’s synthesis")).length).toBe(2);
    expect(calls.slice(7)).toHaveLength(4);
    expect(calls.slice(7).every(c => c.prompt.includes("Permit pending") && !c.prompt.includes("Dock not available"))).toBe(true);
    await send("/council --board No CEO fixture");
    await expect.poll(async () => (await messages()).some(m => m.tool?.name?.includes("Add Ken"))).toBe(true);
    expect(calls.some(call => call.prompt.includes("No CEO fixture"))).toBe(false);
    const ken = (await api("GET", "/api/bots?messages=0")).bots.find((b: { defaultBot?: unknown; chiefOfStaff?: boolean }) => b.defaultBot && b.chiefOfStaff);
    expect(ken?.id).toBeTruthy();
    await api("PATCH", `/api/bots/${ken.id}`, { modelSelection: { instanceId: "openaiCompat", model: models[0] } });
    const responder = { kind: "member", botId: ids[1] };
    const { group: board } = await api("POST", "/api/groups", { name: "Board", memberIds: [ken.id, ids[1]], defaultResponder: responder });
    await api("PATCH", `/api/groups/${board.id}/setup`, { action: "complete", cwd: null, bulletin: "", defaultResponder: responder });
    expect(board.kenBoardState).toBe("setup");
    await expect(api("PATCH", `/api/groups/${board.id}`, { memberIds: [...board.memberIds, ids[0]], expectedMemberIds: board.memberIds })).rejects.toThrow();
    const installed = await api("PATCH", `/api/groups/${board.id}`, { memberIds: [...board.memberIds, ids[2]], expectedMemberIds: board.memberIds });
    expect(installed.group.kenBoardState).toBe("ready");
    await expect(api("PATCH", `/api/groups/${board.id}`, { memberIds: board.memberIds, expectedMemberIds: board.memberIds })).rejects.toThrow();
    const oldRoster = installed.group.memberIds;
    const { bot: replacement } = await api("POST", "/api/bots", { name: "New advisor", modelSelection: { instanceId: "openaiCompat", model: "claude-second" } });
    const members = [...oldRoster, replacement.id];
    const seats = [ken.id, replacement.id, ids[2]];
    const switchPanel = { expectedMemberIds: oldRoster, memberIds: members, expectedKenBoardIds: [], kenBoardIds: seats };
    const update = await api("PATCH", `/api/groups/${board.id}`, switchPanel);
    expect(update.group.kenBoardIds).toEqual(seats);
    expect(update.group.memberIds).toEqual(members);
    await expect(api("PATCH", `/api/groups/${board.id}`, { ...switchPanel, expectedMemberIds: members, kenBoardIds: oldRoster })).rejects.toThrow();
    await expect(api("PATCH", `/api/groups/${board.id}`, { ...switchPanel, expectedMemberIds: members, expectedKenBoardIds: seats, kenBoardIds: [ken.id, ids[0], ids[1]], memberIds: [...members, ids[0]] })).rejects.toThrow();
    expect((await api("GET", "/api/bots?messages=0")).groups.find((room: { id: string }) => room.id === board.id).kenBoardIds).toEqual(seats);
    const statusPath = "/api/groups/" + board.id + "/tasks/" + board.threadId;
    const kenBrief = { at: 0, progress: "Verified local quote", blocker: "Expired certificate", next: "Validate renewal" };
    await expect(phone("PATCH", statusPath, { kenBrief })).rejects.toThrow();
    const saved = await api("PATCH", statusPath, { kenBrief });
    expect(saved.task.kenBrief.at).toBeGreaterThan(0);
    await expect(api("PATCH", statusPath, { kenBrief })).rejects.toThrow();
    const boardStart = new Date();
    await phone("POST", `/api/groups/${board.id}/messages`, { text: "/council --board Reassign the work?", threadId: board.threadId, sendId: "board_fixture_review" });
    await expect.poll(async () => (await api("GET", `/api/threads/${board.threadId}/messages`)).messages.some(
      (m: { text?: string; from?: { botId: string } }) => m.from?.botId === ken.id && m.text?.includes("final from gpt-council")), { timeout: 10000 }).toBe(true);
    const boardCalls = calls.filter(c => c.prompt.includes("Reassign the work?"));
    expect(boardCalls).toHaveLength(5);
    expect(boardCalls.every(c => c.prompt.includes("Expired certificate") && c.prompt.includes("Validate renewal"))).toBe(true);
    expect(boardCalls.filter(c => c.model === "claude-second")).toHaveLength(2);
    expect(boardCalls.some(c => c.model === models[1])).toBe(false);
    expect(boardCalls.filter(c => c.model === models[0])).toHaveLength(1);
    expect(boardCalls[4]?.prompt).toContain("strongest dissent");
    expect(boardCalls.every(c => !c.prompt.includes("Another question"))).toBe(true);
    const settled = await events.until(frame => frame.kind === "group" && frame.group.id === board.id &&
      !frame.group.working && frame.group.usage?.turns === 5);
    expect(settled.group.usage).toMatchObject({ input: 50, output: 25, turns: 5 });
    const boardRows = readUsage(host.info.dataDir, { from: boardStart, to: new Date() })
      .filter(row => row.threadId === board.threadId && (row.model.endsWith("-council") || row.model === "claude-second"));
    expect(boardRows).toHaveLength(5);
    expect(boardRows.every(row => row.usageId && row.input === 10 && row.output === 5)).toBe(true);
    expect(new Set(boardRows.map(row => row.usageId)).size).toBe(5);
    expect(boardRows.map(row => row.model).sort()).toEqual(boardCalls.map(c => c.model).sort());
    // Grow an existing board from two to four directors (two same-family models).
    const { bot: specialist } = await api("POST", "/api/bots", { name: "Specialist", councilAdvisor: true, useDefaults: false,
      modelSelection: { instanceId: "openaiCompat", model: "custom-text" } });
    const wider = [...members, specialist.id];
    const assignments = { [specialist.id]: "Stress test creditors", [ids[2]!]: "Assess backlog" };
    const expand = { expectedMemberIds: members, memberIds: wider, expectedKenBoardIds: seats, kenBoardIds: wider,
      expectedKenBoardTasks: {}, kenBoardTasks: assignments };
    const revised = await api("PATCH", "/api/groups/" + board.id, expand);
    expect(revised.group).toMatchObject({ kenBoardIds: wider, kenBoardTasks: assignments, kenBoardState: "ready" });
    const reopened = (await api("GET", "/api/bots?messages=0")).groups.find((room: { id: string }) => room.id === board.id);
    expect(reopened.kenBoardTasks).toEqual(assignments);
    await expect(api("PATCH", "/api/groups/" + board.id, { ...expand, expectedMemberIds: wider, expectedKenBoardIds: wider,
      kenBoardTasks: {} })).rejects.toThrow();
    await phone("POST", "/api/groups/" + board.id + "/messages", { text: "/council --board Review margins?",
      threadId: board.threadId, sendId: "board_expanded_review" });
    await events.until(frame => frame.kind === "group" && frame.group.id === board.id && !frame.group.working && frame.group.usage?.turns === 14);
    const expanded = calls.filter(c => c.prompt.includes("Review margins?"));
    expect(expanded).toHaveLength(9);
    expect(expanded.filter(c => c.prompt.includes("Stress test creditors")).map(c => c.model)).toEqual(["custom-text", "custom-text", models[0]]);
    expect(expanded.filter(c => c.prompt.includes("Assess backlog")).map(c => c.model)).toEqual([models[2], models[2], models[0]]);
    const { bot: second } = await api("POST", "/api/bots", { name: "Studio lead", modelSelection: { instanceId: "openaiCompat", model: models[0] } });
    await api("PATCH", `/api/bots/${second.id}`, { title: "CEO" });
    const studio = { kind: "member", botId: second.id };
    const { group: other } = await api("POST", "/api/groups", { name: "Studio", memberIds: [second.id, ids[1], ids[2]], defaultResponder: studio });
    await api("PATCH", `/api/groups/${other.id}/setup`, { action: "complete", cwd: null, bulletin: "", defaultResponder: studio });
    expect(other.kenBoardState).toBe("ready");
    await phone("POST", `/api/groups/${other.id}/messages`, { text: "/council --board Studio workload?", threadId: other.threadId, sendId: "studio_board_review" });
    await expect.poll(async () => (await api("GET", `/api/threads/${other.threadId}/messages`)).messages.some(
      (m: { text?: string; from?: { botId: string } }) => m.from?.botId === second.id && m.text?.includes("final from gpt-council")), { timeout: 10000 }).toBe(true);
    const studioCalls = calls.filter(c => c.prompt.includes("Studio workload?"));
    expect(studioCalls).toHaveLength(5);
    expect(studioCalls.every(c => !c.prompt.includes("Assess backlog"))).toBe(true);
    expect(studioCalls.every(c => !c.prompt.includes("Expired certificate"))).toBe(true);
    expect(studioCalls.every(c => !c.prompt.includes("Reassign the work?"))).toBe(true);
    onBallot = () => api("PATCH", statusPath, { kenBrief: { ...saved.task.kenBrief, blocker: "Replacement quote pending" } });
    await phone("POST", "/api/groups/" + board.id + "/messages", {
      text: "/council --board Hold checkpoint", threadId: board.threadId, sendId: "board_stale_review",
    });
    await expect.poll(async () => (await api("GET", "/api/threads/" + board.threadId + "/messages")).messages.some(
      (m: { tool?: { name?: string } }) => m.tool?.name?.includes("did not finish")), { timeout: 10000 }).toBe(true);
    expect(editInFlight).toBeDefined();
    const stale = calls.filter(c => c.prompt.includes("Hold checkpoint"));
    expect(stale.length).toBeGreaterThan(0);
    expect(stale.every(c => c.prompt.includes("Give your independent answer"))).toBe(true);
    // Three concurrent requests may already be in flight. Their usage must stop the next round.
    await api("PUT", "/api/usage/caps", { run: { tokens: 40 } });
    await send("/council --critique Budget fixture");
    await expect.poll(async () => (await messages()).filter(m => m.tool?.name?.includes("did not finish")).length, { timeout: 8000 }).toBeGreaterThanOrEqual(3);
    await expect.poll(async () => (await api("GET", "/api/bots?messages=0")).groups.find((room: { id: string }) => room.id === group.id)?.working).toBe(false);
    expect(calls.filter(c => c.prompt.includes("Budget fixture"))).toHaveLength(3);
    metered = false;
    await api("PUT", "/api/usage/caps", { run: { tokens: 1000 } });
    await send("/council --critique Unmetered fixture");
    await expect.poll(async () => {
      const rows = await messages();
      const request = rows.find(m => m.text === "/council --critique Unmetered fixture");
      return request && rows.some(m => m.replyToId === request.id && m.tool?.name?.includes("did not finish"));
    }, { timeout: 4000 }).toBe(true);
    await expect.poll(async () => (await api("GET", "/api/bots?messages=0")).groups.find((room: { id: string }) => room.id === group.id)?.working).toBe(false);
    const unmetered = calls.filter(c => c.prompt.includes("Unmetered fixture"));
    expect(unmetered).toEqual(firstUnmeteredRequests);
    expect(unmetered).toHaveLength(1);
    expect(unmetered[0]?.prompt).toContain("Give your independent answer");
  } finally { events?.close(); await host.close(); }
}, 90000);
