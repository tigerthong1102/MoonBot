import { expect, it, vi } from "vitest";
import { videoBenchmarks } from "./video-benchmarks.ts";
import type { RoutedClip, VideoRouteAsk } from "./media-router.ts";

const task: VideoRouteAsk = { prompt: "private test", audio: false, frames: [], references: 0 };
const clip = (model: string, usd: number): RoutedClip => ({ provider: "openrouter",
  settings: { seconds: 6, audio: false, resolution: "720p", aspect: "16:9", model, usd } });
const board = (slug: string, elo: number, ci_95: number | null = 9) =>
  ({ id: slug, slug, name: slug + " 720p", model_creator: { name: "Studio" }, elo, ci_95 });
const choices = [clip("studio/v-1.1", 0.46), clip("studio/v-1.2", 0.42), clip("studio/premium", 5), clip("studio/cheap", 0.01)];
const rows = [board("v-1-1", 1300), board("v-1-2", 1450), board("premium", 1510), board("cheap", 1100)];
const response = (data = rows) => Response.json({ data });

it("keeps prompt, account and attachments private, deduplicates lookups, refreshes and separates tracks", async () => {
  let now = 1;
  const fetcher = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
    expect(options?.redirect).toBe("error");
    expect(options?.body).toBeUndefined();
    expect(String(url)).toMatch(/^https:\/\/artificialanalysis\.ai\/api\/v2\/media\/(text|image)-to-video\/models\/free$/);
    expect(new Headers(options?.headers).get("x-api-key")).toBe("test");
    return response(now === 1 ? rows : [board("v-1-1", 1500), board("v-1-2", 1400)]);
  });
  const select = videoBenchmarks("test", fetcher, () => now);
  const pair = await Promise.all([select(choices,task), select(choices,task)]);
  for (const result of pair) {
    expect(result[0]).toEqual({ ...choices[1], benchmark: "Artificial Analysis" });
    expect(result[1]).toBe(choices[0]);
  }
  expect(fetcher).toHaveBeenCalledTimes(1);
  await select(choices, { ...task, frames: ["first_frame"] });
  expect(fetcher.mock.calls[1]?.[0]).toContain("image-to-video");
  now += 86400000;
  expect((await select(choices,task))[0]?.settings.model).toBe("studio/v-1.1");
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("never substitutes a different task, incomplete ranking or more expensive setting", async () => {
  for (const data of [[rows[0]], [rows[0], rows[2]], [rows[0], board("v-1-2", 1520, null)], [rows[0], rows[1], rows[1]],
    [rows[0], board("v-1-20", 1550)], [rows[0], { ...rows[1], name:"V 1080p" }],
    [rows[0], { ...rows[1], model_creator: {name:"Other"} }]]) {
    const select = videoBenchmarks("test", async () => Response.json({data}));
    expect(await select(choices,task)).toBe(choices);
  }
  const select = videoBenchmarks("test", async () => response());
  for (const alternative of [{ seconds:5 }, { aspect:"9:16" }, { audio:true }, { resolution:"480p" }]) {
    const list = [choices[0]!, { ...choices[1]!, settings: { ...choices[1]!.settings, ...alternative } }];
    expect(await select(list,task)).toBe(list);
  }
});

it("keeps a pinned model and skips unsupported requests without a network call", async () => {
  const fetcher = vi.fn(async () => response());
  expect(await videoBenchmarks(undefined, fetcher)(choices,task)).toBe(choices);
  for (const ask of [{...task,model:"studio/v-1.1"}, {...task,audio:true}, {...task,audio:undefined}, {...task,references:1},
    {...task,frames:["last_frame" as const]}]) expect(await videoBenchmarks("test", fetcher)(choices,ask)).toBe(choices);
  expect(fetcher).not.toHaveBeenCalled();
});

it("drops expired data on failure and rate limits subsequent reads", async () => {
  let now = 1;
  const fetcher = vi.fn(async () => now === 1 ? response() : new Response(null, { status:429 }));
  const select = videoBenchmarks("test", fetcher, () => now);
  expect((await select(choices,task))[0]?.benchmark).toBeTruthy();
  now += 86400000;
  expect(await select(choices,task)).toBe(choices);
  expect(await select(choices,task)).toBe(choices);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
