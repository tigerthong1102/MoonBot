import { serverFetch } from "./relay-server";
import topics from "../../shared/discovery-topics.json";

export type Subject = keyof typeof topics;
export type Choices = { alerts: boolean; follow: Subject[]; mute: Subject[]; learn: boolean; measure: boolean };
export type Profile = {
  owner: string;
  revision: string;
  settings: Choices & { enabled: boolean; dismissed: boolean };
};
export type Signal = "open" | "use";
export type Action = "save" | "later" | "clear" | "disable";
export const subjects = Object.keys(topics) as Subject[];
export function topicLabel(key: string, vi: boolean) {
  return Object.hasOwn(topics, key) ? topics[key as Subject][vi ? 1 : 0] : "AI";
}

export async function discoveryRequest(body: Record<string, unknown>, signal?: AbortSignal) {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1") {
    const call = window.ogb?.personalAccount?.discovery;
    return call ? await call(body) : null;
  }
  const response = await serverFetch("/api/web/discovery", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    cache: "no-store",
    signal,
  });
  if ([401, 403, 428].includes(response.status)) return null;
  if (!response.ok) throw Error("Refresh updates");
  return response.json();
}

let current: Profile | undefined;
let generation = 0;
const sent = new Set<string>();
export function forgetUpdates() {
  current = undefined;
  sent.clear();
  generation++;
}
export function activate(profile?: Profile) {
  if (profile?.owner !== current?.owner || profile?.revision !== current?.revision) forgetUpdates();
  current = profile;
}
export function logSubject(topic: Subject, kind: Signal = "use") {
  const data = current;
  if (!data?.settings.enabled || !(data.settings.learn || data.settings.measure) || !Object.hasOwn(topics, topic))
    return;
  const key = [Math.floor(Date.now() / 86400000), topic, kind].join("-");
  if (sent.has(key)) return;
  sent.add(key);
  const start = generation;
  void discoveryRequest({ owner: data.owner, revision: data.revision, action: "signal", topic, kind })
    .then((result) => {
      if (!result && generation === start) forgetUpdates();
    })
    .catch(() => {
      if (generation === start) forgetUpdates();
    });
}
export async function updateChoices(profile: Profile, action: Action, preferences?: Choices) {
  forgetUpdates();
  const result = await discoveryRequest({ owner: profile.owner, revision: profile.revision, action, preferences });
  if (!result || !(result as { ok?: boolean }).ok) throw Error("Refresh updates");
  window.dispatchEvent(new Event("startupbot:updates-changed"));
}
