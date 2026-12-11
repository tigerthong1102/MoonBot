import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import {
  TWIN_ROUTINES_PATH,
  type TwinRoutineChoices,
} from "../shared/twin-routine.ts";
import { AI_TWIN_PATH, type AiTwinView } from "../shared/ai-twin.ts";

it("runs the assigned owner's job via the routine engine and stops it when the Twin is paused", async () => {
  const token = randomBytes(32).toString("base64url");
  const inboxKey = randomBytes(32).toString("base64url");
  const fixture = await launchVerificationServer({
    OMB_TEST_INBOX_KEY: inboxKey,
    OMB_TEST_TWIN_REVIEW: "approve",
    OMB_TEST_DESKTOP_OWNER_TOKEN: token,
    FAKE_CLAUDE_MODE: "hang",
  });
  let broker: Socket | undefined;
  try {
    const url = fixture.info.url;
    const req = (path: string, method = "GET", data?: unknown) =>
      fetch(url + path, {
        method,
        headers: {
          "x-openmausbot-desktop-owner": token,
          origin: url,
          "content-type": "application/json",
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
    async function json<T>(path: string, method = "GET", data?: unknown) {
      const r = await req(path, method, data);
      const body = await r.text();
      expect(r.status, method + " " + path + " " + body).toBeLessThan(300);
      return JSON.parse(body) as T;
    }
    const { creationEpoch } = await json<AiTwinView>(AI_TWIN_PATH);
    const { twin } = await json<AiTwinView>(AI_TWIN_PATH, "POST", {
      name: "Routine Twin",
      creationEpoch,
      creationId: randomUUID(),
      createConsent: true,
    });
    const { bot } = await json<{ bot: { id: string } }>("/api/bots", "POST", {
      name: "Task executor",
    });
    const dump = join(fixture.info.dataDir, "routine-model-call.json"),
      wrapper = join(fixture.info.dataDir, "capture.mjs");
    writeFileSync(
      wrapper,
      [
        "#!/usr/bin/env node",
        `process.env.FAKE_CLAUDE_DUMP=${JSON.stringify(dump)};`,
        `await import(${JSON.stringify(new URL("./testing/fake-claude-cli.ts", import.meta.url).href)});`,
      ].join("\n"),
      { mode: 0o700 },
    );
    await json("/api/instances/claude", "PATCH", { cli: wrapper });
    await json("/api/bots/" + bot.id, "PATCH", { approvalMode: "ask" });
    const { routine } = await json<{ routine: { id: string } }>(
      "/api/routines",
      "POST",
      {
        name: "Scheduled job",
        prompt: "Old job",
        botId: bot.id,
        schedule: {
          type: "cron",
          expression: "0 4 * * *",
          timeZone: "Asia/Ho_Chi_Minh",
        },
      },
    );
    const list = () => json<TwinRoutineChoices>(TWIN_ROUTINES_PATH);
    const row = (await list()).routines.find((r) => r.id === routine.id)!;
    const link = {
      id: twin!.id,
      revision: twin!.revision,
      updatedAt: row.updatedAt,
      routine: routine.id,
    };
    const job =
      "Compare two synthetic flight offers: A costs 90 plus 35 for one bag; B costs 110 including one bag. Report the cheaper total. Do not buy anything.";
    expect(
      (
        await req(TWIN_ROUTINES_PATH, "PATCH", {
          ...link,
          assignment: { job, mode: "automatic" },
        })
      ).status,
    ).toBe(409);
    await json("/api/bots/" + bot.id, "PATCH", {
      approvalMode: "full",
      applyToAllThreads: true,
    });
    const large = await json<TwinRoutineChoices>(TWIN_ROUTINES_PATH, "PATCH", {
      ...link,
      assignment: { job: "旅".repeat(3000), mode: "each-step" },
    });
    link.updatedAt = large.routines.find((r) => r.id === routine.id)!.updatedAt;
    const assigned = await json<TwinRoutineChoices>(
      TWIN_ROUTINES_PATH,
      "PATCH",
      { ...link, assignment: { job, mode: "each-step" } },
    );
    expect(
      assigned.routines.find((r) => r.id === routine.id)?.assignment,
    ).toMatchObject({ job, twin: twin!.id });
    const addScript = await req("/api/routines/" + routine.id, "PATCH", {
      script: { code: "return { state: 1 };" },
    });
    expect(addScript.status).toBe(400);
    expect(await addScript.text()).toContain("AI Twin assignment");
    await json("/api/routines/" + routine.id + "/run", "POST", {});
    const run = async () =>
      (
        await json<{
          runs: {
            id: string;
            routineId: string;
            status: string;
            prompt: string;
            threadId?: string;
            error?: string;
          }[];
        }>("/api/routines")
      ).runs.find((r) => r.routineId === routine.id);
    await expect
      .poll(async () => (await run())?.status, { timeout: 20000 })
      .toBe("running");
    expect((await run())?.prompt).toContain(job);
    await expect.poll(() => existsSync(dump), { timeout: 20000 }).toBe(true);
    const call = JSON.parse(readFileSync(dump, "utf8"));
    expect(call.argv).toContain("--permission-prompt-tool");
    expect(call.argv).not.toContain("bypassPermissions");
    expect(call.askSocket).toEqual(expect.any(String));
    broker = connect(call.askSocket);
    await new Promise<void>((resolve, reject) =>
      broker!.once("connect", resolve).once("error", reject),
    );
    const path = TWIN_ROUTINES_PATH + "/question";
    async function question(body: Record<string, unknown>) {
      const nonce = randomUUID(),
        expires = Date.now() + 15000;
      const mac = createHmac("sha256", inboxKey)
        .update(
          JSON.stringify(["inbox-v1", "POST", path, body, expires, nonce]),
        )
        .digest("hex");
      return fetch(url + path, {
        method: "POST",
        headers: {
          origin: url,
          "content-type": "application/json",
          "x-openmausbot-desktop-owner": token,
          "x-twin-inbox-proof": [expires, nonce, mac].join("."),
        },
        body: JSON.stringify(body),
      });
    }
    const original = await run();
    const proofBody = { routine: routine.id };
    expect((await req(path, "POST", proofBody)).status).toBe(404);
    broker.write(
      JSON.stringify({
        t: "ask",
        kind: "question",
        id: randomUUID(),
        tool: "AskUserQuestion",
        input: {
          questions: [
            {
              question: "Compare which synthetic offers?",
              options: [{ label: "A and B" }, { label: "C and D" }],
            },
          ],
        },
      }) + "\n",
    );
    await expect
      .poll(async () => (await question(proofBody)).status, { timeout: 15000 })
      .toBe(200);
    const q = (await (await question(proofBody)).json()) as {
      id: string;
      choices: string[];
    };
    expect(q.choices).toEqual(["A and B", "C and D"]);
    expect(
      (await question({ ...proofBody, id: randomUUID(), picked: 0 })).status,
    ).toBe(409);
    const answer = new Promise<string>((resolve) =>
      broker!.once("data", (data) => resolve(data.toString())),
    );
    expect((await question({ ...proofBody, id: q.id, picked: 0 })).status).toBe(
      200,
    );
    expect(await answer).toContain("A and B");
    expect((await question({ ...proofBody, id: q.id, picked: 0 })).status).toBe(
      409,
    );
    expect(await run()).toMatchObject({
      id: original!.id,
      threadId: original!.threadId,
      status: "running",
    });
    broker.write(
      JSON.stringify({
        t: "ask",
        id: randomUUID(),
        tool: "mcp__composio__COMPOSIO_SEARCH_TOOLS",
        input: { queries: [{ use_case: "compare fixture offers" }] },
      }) + "\n",
    );
    await expect
      .poll(async () => (await run())?.status, { timeout: 15000 })
      .toBe("waiting");
    expect((await question(proofBody)).status).toBe(409);
    const journal = join(fixture.info.dataDir, "routines.json");
    expect(existsSync(journal) && readFileSync(journal, "utf8")).toContain(
      assigned.routines.find((r) => r.id === routine.id)!.assignment!.id,
    );
    await json(AI_TWIN_PATH, "PATCH", {
      id: twin!.id,
      revision: twin!.revision,
      paused: true,
    });
    await expect
      .poll(async () => (await run())?.status, { timeout: 15000 })
      .toBe("cancelled");
    await json("/api/routines/" + routine.id + "/run", "POST", {});
    await expect
      .poll(async () => (await run())?.status, { timeout: 15000 })
      .toBe("failed");
    expect((await run())?.error).toContain("AI Twin assignment");
    broker.destroy();
    broker = undefined;
    const paused = (await json<AiTwinView>(AI_TWIN_PATH)).twin!;
    const resumed = (
      await json<AiTwinView>(AI_TWIN_PATH, "PATCH", {
        id: paused.id,
        revision: paused.revision,
        name: paused.name,
        style: paused.style,
        paused: false,
      })
    ).twin!;
    const current = (await list()).routines.find((r) => r.id === routine.id)!;
    const next = {
      ...link,
      revision: resumed.revision,
      updatedAt: current.updatedAt,
    };
    await json(TWIN_ROUTINES_PATH, "PATCH", {
      ...next,
      assignment: { job, mode: "automatic" },
    });
    rmSync(dump);
    await json("/api/routines/" + routine.id + "/run", "POST", {});
    await expect.poll(() => existsSync(dump), { timeout: 20000 }).toBe(true);
    expect(JSON.parse(readFileSync(dump, "utf8")).argv).toContain(
      "bypassPermissions",
    );
    await json("/api/routines/" + routine.id, "PATCH", {
      name: "Edited assignment",
    });
    await expect
      .poll(async () => (await run())?.status, { timeout: 15000 })
      .toBe("cancelled");
    const removed = (await list()).routines.find((r) => r.id === routine.id)!;
    await json(TWIN_ROUTINES_PATH, "PATCH", {
      ...next,
      updatedAt: removed.updatedAt,
      assignment: null,
    });
    await expect
      .poll(async () => (await run())?.status, { timeout: 15000 })
      .toBe("cancelled");
  } finally {
    broker?.destroy();
    await fixture.close();
  }
}, 90000);
