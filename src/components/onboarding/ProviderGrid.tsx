import { InstanceProviderMark, PresetProviderMark } from "@/components/ProviderIcons";
import { engineReady } from "@/components/EngineLibrary";
import { t } from "@/lib/i18n";
import { firstAis } from "@/lib/onboarding";
import type { InstanceInfo } from "@/state/store";

const shortcuts = [
  { name: "Gemini", drivers: ["antigravityAgent", "geminiAgent"] },
  { name: "Grok", drivers: ["grokAgent", "grokBuild"] },
  { name: "DeepSeek", drivers: ["deepseekAgent"] },
  { name: "Mistral", drivers: ["mistral", "mistralVibeAgent"] },
  { name: "Qwen Code", drivers: ["qwenAgent"] },
  { name: "Kimi", drivers: ["kimiAgent"] },
  { name: "MiniMax", drivers: ["minimaxCodeAgent"] },
];

type Props = {
  instances: InstanceInfo[];
  onChoose: (choice: { preferredId?: string }) => void;
};

export function ProviderPills({ instances, exclude, onChoose }: Props & { exclude?: (InstanceInfo | undefined)[] }) {
  const available = instances.filter((entry) => entry.install && !entry.readOnly
    && (entry.access !== "custom" || entry.driverKind === "qwenAgent")
    && !entry.snapshot.authenticationUnavailableReason && !entry.snapshot.paidPlanRequired && !engineReady(entry)
    && !exclude?.includes(entry));
  const first = exclude ? [] : firstAis(available).flatMap(({ kind, instance }) =>
    kind === "opencode" ? [] : [{ name: kind === "claude" ? "Claude" : "ChatGPT", instance }]);
  const claude = available.find(entry => entry.driverKind === "claudeAgent" && entry.access === "api");
  if (claude && !exclude?.some(entry => entry?.driverKind === "claudeAgent") && !first.some(item => item.name === "Claude")) {
    first.unshift({ name: "Claude", instance: claude });
  }
  const others = shortcuts.flatMap(({ name, drivers }) => {
    const instance = drivers.map((driver) => available.find((entry) => entry.driverKind === driver)).find(Boolean);
    return instance ? [{ name, instance }] : [];
  });
  const router = available.find(entry => entry.instanceId === "openrouter" && entry.driverKind === "openai-compat");
  const choices = [...first, ...others];
  if (router) choices.push({ name: "OpenRouter", instance: router });
  const priority = ["ChatGPT", "Claude", "Gemini", "OpenRouter", "Grok", "DeepSeek"];
  const visible = exclude ? choices : priority.flatMap(label => choices.filter(choice => choice.name === label));
  return visible.map(({ name, instance }) => {
    const label = t("onboarding.meet.connectNamed", { name });
    return (
      <button key={name} type="button" title={label} aria-label={label} aria-haspopup="dialog"
        className="ui-button ui-button-pill" onClick={() => onChoose({ preferredId: instance.instanceId })}>
        {name === "OpenRouter" ? <PresetProviderMark preset="openrouter" size={14} /> :
          instance.driverKind !== "minimaxCodeAgent" && <InstanceProviderMark instance={instance} size={14} />}
        {name}
      </button>
    );
  });
}

export function ProviderGrid({ instances, onChoose, chat = false }: Props & { chat?: boolean }) {
  return (
    <div className="flex w-[570px] max-w-full flex-col items-center gap-2">
      <div data-provider-grid="" className="flex w-full flex-wrap items-center justify-center gap-2">
        <ProviderPills instances={instances} onChoose={onChoose} />
      </div>
      <button type="button" data-helper-step={chat ? "ai" : undefined} aria-haspopup="dialog"
        className="ui-button ui-button-ghost ui-button-sm"
        onClick={() => onChoose({})}>{t("onboarding.meet.seeMore")}</button>
    </div>
  );
}
