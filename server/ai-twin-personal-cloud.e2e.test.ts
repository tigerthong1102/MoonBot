import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { launchCloudSendFixture } from "../scripts/testing/cloud-send-fixture.ts";
import { AI_TWIN_LEARNING_PATH, AI_TWIN_LESSONS_PATH, AI_TWIN_LOOKUP_PATH, AI_TWIN_PATH } from "../shared/ai-twin.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("lets a paired Personal Cloud owner manage a Twin and recall a saved lesson", async () => {
  const cloud = await launchCloudSendFixture({ onePasswordToken: "synthetic-cloud-twin-fixture" });
  try {
    const opened = await cloud.onCloud("GET", AI_TWIN_PATH);
    expect(opened).toMatchObject({ status: 200, body: { twin: null } });

    const created = await cloud.onCloud("POST", AI_TWIN_PATH, {
      name: "Workshop Twin", creationId: randomUUID(), creationEpoch: opened.body.creationEpoch, createConsent: true,
    });
    expect(created).toMatchObject({ status: 201, body: { twin: { name: "Workshop Twin" } } });
    const { id, revision } = created.body.twin;
    const edited = await cloud.onCloud("PATCH", AI_TWIN_PATH, { id, revision, name: "Workshop Twin", style: "Use short sentences.", paused: false });
    expect(edited).toMatchObject({ status: 200, body: { twin: { id, style: "Use short sentences." } } });

    const lesson = { question: "When does the workshop open?", answer: "At noon." };
    const saved = await cloud.onCloud("POST", AI_TWIN_LESSONS_PATH, {
      id, revision: edited.body.twin.revision, saveAsLesson: true, ...lesson,
    });
    expect(saved).toMatchObject({ status: 200, body: { lessons: [lesson] } });
    const current = await cloud.onCloud("GET", AI_TWIN_PATH);
    expect(current).toMatchObject({ status: 200, body: { twin: { id, style: "Use short sentences." }, lessons: [lesson] } });
    const found = await cloud.onCloud("POST", AI_TWIN_LOOKUP_PATH, {
      id, revision: current.body.twin.revision, question: lesson.question,
    });
    expect(found).toMatchObject({ status: 200, body: { lesson } });
    expect((await cloud.onCloud("GET", AI_TWIN_LEARNING_PATH)).status).toBe(200);
  } finally {
    await cloud.close();
  }
}, hostTimeout(120_000));
