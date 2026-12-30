import { t } from "./i18n";
import { onUpdateActivity, onQuestionHint } from "./update-events";
import { accountActivityAllowed } from "./usage-data";
import { serverFetch } from "./relay-server";
import topics from "../../shared/discovery-topics.json";

export type Subject = keyof typeof topics;
export type Choices = {
  alerts: boolean;
  questions?: boolean;
  less?: Subject[];
  follow: Subject[];
  mute: Subject[];
  learn: boolean;
  measure: boolean;
};
export type Profile = {
  owner: string;
  revision: string;
  settings: Choices & { enabled: boolean; dismissed: boolean };
};
export type Signal = "open" | "use";
export type Action = "save" | "later" | "clear" | "disable";
export const subjects = Object.keys(topics) as Subject[];
export function topicLabel(key: string) {
  return Object.hasOwn(topics, key) ? t(("personalUpdates.topic." + key) as `personalUpdates.topic.${Subject}`) : "AI";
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
  onUpdateActivity();
  onQuestionHint();
  current = undefined;
  sent.clear();
  generation++;
}
export function activate(profile?: Profile) {
  if (profile?.owner !== current?.owner || profile?.revision !== current?.revision) forgetUpdates();
  current = profile;
  onQuestionHint(
    profile?.settings.enabled && profile.settings.questions && accountActivityAllowed()
      ? (key) => queue({ action: "pulse", key })
      : undefined,
  );
  onUpdateActivity(
    profile?.settings.enabled && (profile.settings.learn || profile.settings.measure)
      ? (key) => queue({ action: "pulse", key })
      : undefined,
  );
}
export function logSubject(topic: Subject, kind: Signal = "use") {
  const data = current;
  if (!data?.settings.enabled || !(data.settings.learn || data.settings.measure) || !Object.hasOwn(topics, topic))
    return;
  const key = [Math.floor(Date.now() / 86400000), topic, kind].join("-");
  if (sent.has(key)) return;
  sent.add(key);
  queue({ action: "signal", topic, kind });
}
export async function updateChoices(profile: Profile, action: Action, preferences?: Choices, onLateSave?: () => void) {
  forgetUpdates();
  const controller = new AbortController();
  let timer: number | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      controller.abort();
      reject(Error("Refresh updates"));
    }, 15_000);
  });
  try {
    const body = { owner: profile.owner, revision: profile.revision, action, preferences };
    const confirmed = discoveryRequest(body, controller.signal).then(result => {
      if (!result || !(result as { ok?: boolean }).ok) throw Error("Refresh updates");
      window.dispatchEvent(new Event("startupbot:updates-changed"));
      if (controller.signal.aborted) onLateSave?.();
    });
    await Promise.race([confirmed, deadline]);
  } finally {
    window.clearTimeout(timer);
  }
}

let chain = Promise.resolve();
function queue(body: Record<string, unknown>) {
  const data = current;
  const start = generation;
  const question = typeof body.key === "string" && body.key.startsWith("q.");
  if (
    !data?.settings.enabled ||
    (question ? !data.settings.questions : !(data.settings.learn || data.settings.measure)) ||
    !accountActivityAllowed()
  )
    return;
  chain = chain.then(async () => {
    if (generation !== start || !accountActivityAllowed()) return;
    try {
      const result = await discoveryRequest({ ...body, owner: data.owner, revision: data.revision });
      if (!result?.ok && generation === start) forgetUpdates();
    } catch {
      if (generation === start) forgetUpdates();
    }
  });
}
export function trackGuide(stamp: number, lang: string) {
  if (current?.settings.measure) queue({ action: "guide", stamp, lang });
}
export function syncActivity(profile?: Profile) {
  if (
    !profile?.settings.enabled ||
    !(profile.settings.learn || profile.settings.measure || profile.settings.questions)
  ) {
    forgetUpdates();
    return;
  }
  activate(profile);
}
