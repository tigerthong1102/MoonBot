import { z } from "zod";
import type { RoutedClip, VideoRouteAsk } from "./media-router.ts";

type Track = "text-to-video" | "image-to-video";
const rating = z.object({
  id: z.string().min(1).max(128),
  slug: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,150}$/),
  name: z.string().min(1).max(200),
  elo: z.number().positive().max(5000),
  ci_95: z.number().nonnegative().max(500).nullable(),
  model_creator: z.object({ name: z.string().min(1).max(100) }),
});
const leaderboard = z.object({ data: z.array(rating).max(2000) });
type Rating = z.infer<typeof rating>;
const normalize = (id: string) => id.toLowerCase().replaceAll(".", "-");
const day = 86400000;

function identify(clip: RoutedClip, rows: Rating[]) {
  const { model, resolution } = clip.settings;
  const parts = model.split("/");
  const slug = normalize(parts.at(-1)!);
  const vendor = parts.length === 2 ? parts[0] : clip.provider === "gemini" ? "google" : clip.provider;
  const matches = rows.filter(r => {
    const creator = r.model_creator.name.toLowerCase().split(" ")[0];
    if (creator !== vendor || normalize(r.slug) !== slug) return false;
    const size = /\b(\d{3,4}p|[248]k)\b/i.exec(r.name)?.[0];
    return !size || size.toLowerCase() === resolution.toLowerCase();
  });
  return matches.length === 1 && matches[0]!.ci_95 !== null ? matches[0] : undefined;
}

export function compareClips(clips: RoutedClip[], rows: Rating[]): RoutedClip[] {
  const first = clips[0];
  if (!first) return clips;
  const base = first.settings;
  const current = identify(first, rows);
  if (!current) return clips;
  const alternatives = clips.flatMap(clip => {
    const s = clip.settings;
    if (s.usd > base.usd || s.seconds !== base.seconds || s.aspect !== base.aspect ||
        s.audio !== base.audio || s.resolution !== base.resolution) return [];
    const result = identify(clip, rows);
    return result ? [{ clip, result }] : [];
  });
  if (new Set(alternatives.map(o => o.result.id)).size < 2) return clips;
  const best = Math.max(...alternatives.map(o => o.result.elo - o.result.ci_95!));
  const competitive = alternatives.filter(o => o.result.elo + o.result.ci_95! >= best && o.result.elo >= current.elo);
  competitive.sort((a, b) => a.clip.settings.usd - b.clip.settings.usd || b.result.elo - a.result.elo);
  const winner = competitive[0]?.clip;
  if (!winner) return clips;
  return [{ ...winner, benchmark: "Artificial Analysis" }, ...clips.filter(c => c !== winner)];
}

// https://artificialanalysis.ai/data-api/docs/reference — the free video tracks measure silent video only.
export function videoBenchmarks(key: string | undefined, request: typeof fetch, now = Date.now) {
  const cache = new Map<Track, { until: number; pending: Promise<Rating[]> }>();
  async function load(track: Track) {
    const previous = cache.get(track);
    if (previous && previous.until > now()) return previous.pending;
    const pending = (async () => {
      try {
        const response = await request("https://artificialanalysis.ai/api/v2/media/" + track + "/models/free", {
          redirect: "error", signal: AbortSignal.timeout(2500), headers: { "x-api-key": key!, accept: "application/json" },
        });
        if (!response.ok || Number(response.headers.get("content-length")) > 2000000) {
          await response.body?.cancel();
          return [];
        }
        return leaderboard.parse(await response.json()).data;
      } catch {
        return [];
      }
    })();
    const entry = { until: now() + day, pending };
    cache.set(track, entry);
    const rows = await pending;
    if (!rows.length) entry.until = now() + 3600000;
    return rows;
  }
  return async (clips: RoutedClip[], ask: VideoRouteAsk) => {
    if (!key || ask.model || ask.audio !== false || ask.references || clips.length < 2 ||
        ask.frames.length > 1 || ask.frames.includes("last_frame") || clips[0]?.settings.audio !== false) return clips;
    const rows = await load(ask.frames.length ? "image-to-video" : "text-to-video");
    return compareClips(clips, rows);
  };
}
