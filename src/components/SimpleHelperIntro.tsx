// Modified for StartupBot.
import { isDefaultCeo } from "../../shared/default-bot";
import { useEffect, useRef, useState } from "react";

import { useWelcomeLines } from "@/lib/ken-welcome";
import { cn } from "@/lib/cn";
import { DEFAULT_BOT_NAME, introChips, introStaged, stageIntro, useWelcomingBot } from "@/lib/default-bot";
import { offersNotificationChip, useNotificationStatus } from "@/lib/notification-status";
import { t } from "@/lib/i18n";
import { detectSetupWithin, localSetupImport, setupImportApi } from "@/lib/setup-import";
import { api, type Bot, type InstanceInfo, type Message } from "@/state/store";
import { sameFields, useStoreSelector } from "@/state/store-select";
import { useTeamPeople, type TeamPeople } from "@/state/team-people";
import { freeFallback } from "../../shared/ai-ranking";
import { greetingName } from "../../shared/greeting-name";
import { followupText, type HelperFollowupFacts } from "../../shared/helper-followup";
import { joinedCorners, SIMPLE_BOT_BUBBLE, SIMPLE_BUBBLE_MAX } from "./chat-bubble";
import { engineReady } from "./EngineLibrary";
import { IntroChips } from "./HelperSetup";
import { usePrefersReducedMotion } from "./mascot-clock";
import { preloadConnectedApps } from "@/lib/connected-apps";

export const INTRO_TIMING = { first: 300, line: 700, chips: 150 } as const;
const LOOK_MS = 3_000;
const DELAYS = [INTRO_TIMING.first, INTRO_TIMING.line, INTRO_TIMING.chips];

export function introLines(input: { name: string; chief: boolean; ceo?: boolean; person?: string; team?: string }): [string, string] {
  const team = input.team ? t("helperIntro.team", { team: input.team }) : "";
  const lead = input.ceo ? t("helperIntro.ceo") : input.chief ? t("helperIntro.lead.chiefOfStaff") : input.team ? t("helperIntro.lead.member") : t("helperIntro.lead.helper");
  const hello = input.chief ? t("helperIntro.hello", { name: input.name })
    : input.person ? t("helperIntro.hi.helperNamed", { name: input.name, person: input.person }) : t("helperIntro.hi.helper", { name: input.name });
  return [hello, [lead, team].filter(Boolean).join(" ")];
}

export function followupLine(facts: Pick<HelperFollowupFacts, "ai" | "connects">): string | undefined {
  return followupText(facts, (key, params) => t(key, params));
}

/** Who a User reads connects the AI, once the team's people are known; nothing for someone who can connect one themselves. */
export function whoConnectsAi(team: Pick<TeamPeople, "people" | "admin"> | null): string | undefined {
  return team && !team.admin ? team.people.find((person) => person.role === "owner")?.name ?? "" : undefined;
}

function thinksWith(bot: Bot | undefined, instances: readonly InstanceInfo[]): HelperFollowupFacts["ai"] {
  const works = (instance: InstanceInfo) => engineReady(instance) && !freeFallback(instance);
  if (instances.some((instance) => instance.instanceId === bot?.modelSelection.instanceId && works(instance)) || instances.some(works)) return "own";
  return instances.some((instance) => engineReady(instance) && freeFallback(instance)) ? "backup" : "none";
}

interface Look {
  appsConnected: boolean;
  phonePaired?: boolean;
  importFound?: boolean;
  settled: boolean;
}

function useSetupStatus(enabled: boolean): Look {
  const [found, setFound] = useState<Look>({ appsConnected: false, settled: false });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const apps = preloadConnectedApps()
      .then((inventory) => Object.values(inventory.services).some((status) => status.connected))
      .catch(() => false);
    const phones = api<{ phones?: unknown[] }>("/api/phones").then((response) => (response.phones?.length ?? 0) > 0).catch(() => undefined);
    const look = localSetupImport(false) ? detectSetupWithin(setupImportApi) : null;
    const timer = setTimeout(() => { if (active) setFound((now) => ({ ...now, settled: true })); }, LOOK_MS);
    void Promise.all([apps, phones, look?.found ?? null]).then(([appsConnected, phonePaired, detection]) => {
      if (active) setFound({ appsConnected, phonePaired, importFound: Boolean(detection), settled: true });
    });
    return () => {
      active = false;
      clearTimeout(timer);
      look?.cancel();
    };
  }, [enabled]);
  return found;
}

function useArrival(first: boolean) {
  const reduced = usePrefersReducedMotion();
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    if (first && !reduced) setStep(0);
  }, [first, reduced]);
  useEffect(() => {
    if (step === null || step >= DELAYS.length || reduced) return;
    const timer = setTimeout(() => setStep(step + 1), DELAYS[step]);
    return () => clearTimeout(timer);
  }, [step, reduced]);
  return { shown: reduced ? DELAYS.length : step ?? (first ? 0 : DELAYS.length), staged: !reduced && step !== null };
}

export function SimpleHelperIntro({ botId, message, answered, followup }: {
  botId: string; threadId: string; message: Message; answered: boolean; followup?: Message;
}) {
  const state = useStoreSelector((s) => ({ bots: s.bots, config: s.config, instances: s.instances }), sameFields);
  const welcoming = useWelcomingBot();
  const hidden = welcoming === botId;
  const bot = state.bots.find((candidate) => candidate.id === botId);
  const team = bot?.defaultBot?.person ? state.config?.team?.name : undefined;
  const person = greetingName(state.config?.profile?.name) || undefined;
  const welcome = useWelcomeLines(message.kenWelcome && isDefaultCeo(bot) ? message.id : undefined, bot?.name ?? DEFAULT_BOT_NAME, answered);
  const lines = welcome ?? introLines({ name: bot?.name ?? DEFAULT_BOT_NAME, chief: Boolean(bot?.chiefOfStaff), ceo: isDefaultCeo(bot), person, team });
  const setup = useSetupStatus(!answered);
  const ai = thinksWith(bot, state.instances);
  const people = useTeamPeople();
  const teamWorkspace = Boolean(state.config?.team || bot?.defaultBot?.person);
  const connects = people ? whoConnectsAi(people) : teamWorkspace ? followup?.helperFollowup?.connects ?? "" : undefined;

  const [first, setFirst] = useState(false);
  const due = !hidden && introStaged(botId);
  const seen = useRef(false);
  useEffect(() => {
    if (!hidden && !first && !due && !document.querySelector("[data-welcome]")) seen.current = true;
  });
  useEffect(() => {
    if (!due) return;
    stageIntro(null);
    setFirst(true);
  }, [due]);
  const { shown, staged } = useArrival(!message.kenWelcome && (first || due) && !seen.current);
  const notifications = useNotificationStatus().status;
  if (hidden || welcome === null) return null;

  const showSetup = !answered && shown >= DELAYS.length && setup.settled;
  const hint = showSetup && followupLine({ ai, connects });
  const bubbles = lines.slice(0, shown);
  if (hint) bubbles.push(hint);
  const chips = !showSetup ? [] : introChips({
    aiReady: ai === "own",
    ownBots: state.bots.filter((candidate) => !candidate.hidden && !candidate.defaultBot).length,
    onCloud: state.config?.cloudHome === true,
    team: teamWorkspace,
    remote: typeof window !== "undefined" && window.ogb?.remoteClient?.active === true,
    appsConnected: setup.appsConnected,
    phonePaired: setup.phonePaired,
    importFound: setup.importFound,
    notificationsOff: offersNotificationChip(notifications),
  });
  return (
    <div data-helper-intro={message.id} className="flex w-full flex-col items-start gap-1">
      {bubbles.map((text, index) => (
        <div
          key={index}
          data-chat-bubble="simple"
          data-helper-line={index}
          {...(index === lines.length ? { "data-helper-followup": "" } : {})}
          className={cn("w-fit", SIMPLE_BUBBLE_MAX, SIMPLE_BOT_BUBBLE, joinedCorners("start", { above: index > 0, below: index < bubbles.length - 1 }),
            staged && "animate-msg-in")}
        >
          {text}
        </div>
      ))}
      <IntroChips chips={chips} />
    </div>
  );
}
