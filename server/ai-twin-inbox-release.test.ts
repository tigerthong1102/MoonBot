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

it.each(["What is my verification code?", "Authentication code?", "2FA?", "What is my password?", "Mật khẩu của tôi là gì?", "My PIN?", "API key", "My password is swordfish", "The passcode is sunflower.", "Mật khẩu của tôi là hoahồng", "My PIN is 1234", '{"pin":"1234"}', "Basic dXNlcjpwYXNz", '{"password":"fixture123"}', "Card 4111 1111 1111 1111"])("withholds a previously saved sensitive query, answer or alias", secret => {
  const twin = { id: "twin", name: "Twin", revision: 1, style: "", paused: false, createdAt: 1, updatedAt: 1 };
  const base: AiTwinLesson = { id: "lesson", origin: "manual", question: "When do doors open?", answer: "At noon.", source: "owner", allowProvider: true, updatedAt: 1 };
  for (const lesson of [{ ...base, question: secret, answer: "482913" }, { ...base, question: secret, answer: "swordfish" }, { ...base, answer: secret }, { ...base, question: secret }, { ...base, aliases: [secret] }]) {
    expect(inboxLessonChoices({ twin, lessons: [lesson], creationEpoch: "fixture" })).toEqual([]);
  }
});
