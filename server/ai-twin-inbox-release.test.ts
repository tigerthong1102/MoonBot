import { expect, it } from "vitest";
import type { AiTwinLesson } from "../shared/ai-twin.ts";
import { inboxLessonChoices } from "./ai-twin-inbox-release.ts";

it("offers only manually taught lessons with explicit provider permission", () => {
  const base = { question: "When do doors open?", answer: "At noon.", source: "owner", allowProvider: true, updatedAt: 1 } as const;
  const lessons: AiTwinLesson[] = [
    { ...base, id: "manual", origin: "manual" },
    { ...base, id: "conversation", origin: "conversation" },
    { ...base, id: "legacy" },
    { ...base, id: "local", origin: "manual", allowProvider: undefined },
  ];
  const twin = { id: "twin", name: "Twin", revision: 1, style: "", paused: false, createdAt: 1, updatedAt: 1 };
  expect(inboxLessonChoices({ creationEpoch: "fixture", twin, lessons })).toHaveLength(1);
  expect(inboxLessonChoices({ creationEpoch: "fixture", twin, lessons: lessons.slice(1) })).toEqual([]);
});
