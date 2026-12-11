import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../../../control-omb.ts";

it("saves 1,000 bilingual owner-approved lessons over HTTP and verifies corrections and deletion", async () => {
  const owner = randomBytes(32).toString("base64url");
  const server = await launchVerificationServer({
    OMB_TEST_TWIN_REVIEW: "approve",
    OMB_TEST_DESKTOP_OWNER_TOKEN: owner,
    OMB_DEV_TRUST_LOCAL_BROWSER: "0",
  });

  async function request(method, path, body) {
    const response = await fetch(server.info.url + "/api/ai-twin" + path, {
      method,
      headers: { "content-type": "application/json", "x-openmausbot-desktop-owner": owner },
      ...(body && { body: JSON.stringify(body) }),
    });
    const result = await response.json();
    expect(response.ok, JSON.stringify(result.error)).toBe(true);
    return result;
  }

  // Reuse the order-ready corpus qualified against the pre-sync destination.
  const question = (i) => i % 2 ? `When is order ${i} ready?` : `Đơn hàng ${i} sẵn sàng ngày nào?`;
  const answer = (i) => i % 2 ? `Order ${i} is ready on June ${1 + i % 28}.` : `Đơn hàng ${i} sẵn sàng ngày ${1 + i % 28} tháng 6.`;
  try {
    const { creationEpoch } = await request("GET", "");
    let { twin } = await request("POST", "", { creationEpoch, creationId: randomUUID(), name: "Closure QA", createConsent: true });
    for (let i = 1; i <= 1_000; i++) {
      ({ twin } = await request("POST", "/lessons", { id: twin.id, revision: twin.revision, saveAsLesson: true, question: question(i), answer: answer(i) }));
    }
    const profile = await request("GET", "");
    expect(profile.lessons).toHaveLength(1_000);
    const identify = () => ({ id: twin.id, revision: twin.revision });
    for (let i = 1; i <= 1_000; i += 11) {
      expect((await request("POST", "/lookup", { ...identify(), question: question(i) })).lesson.answer).toBe(answer(i));
    }
    const last = profile.lessons.find((lesson) => lesson.question === question(1_000));
    const correction = "Đính chính lịch giao sang tháng 7.";
    ({ twin } = await request("POST", "/lessons", { ...identify(), lessonId: last.id, saveAsLesson: true, question: last.question, answer: correction }));
    expect((await request("POST", "/lookup", { ...identify(), question: last.question })).lesson.answer).toBe(correction);
    expect((await request("DELETE", "", identify())).twin).toBeNull();
  } finally {
    await server.close();
  }
}, 900_000);
