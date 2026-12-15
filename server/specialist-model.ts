import { EFFORT_LEVELS, type ModelSelection } from "../shared/wire.ts";
import type { ModelCatalog } from "./contracts.ts";

export type Workload = "routine" | "analysis" | "critical";
type Engine = { driverKind: string; enabled?: boolean; models: ModelCatalog };
type Option = ModelCatalog["options"][number];

function tier(option: Option) {
  const label = (option.id.split("/").at(-1) + " " + option.label).toLowerCase().replace(/[_-]/g, " ");
  if (/\b(?:tiny|nano|mini|lite|flash|haiku|small|fast)\b/.test(label)) return 0;
  if (/\b(?:opus|pro|ultra|flagship|astra|large)\b/.test(label)) return 2;
  return 1;
}

function version(option: Option) {
  return (option.id.split("/").at(-1) ?? "").match(/\d+(?:[.-]\d+)*/)?.[0].replaceAll("-", ".") ?? "";
}

// The live thread selects the account. An injected local model must never become a cloud request.
export function specialistModel(current: ModelSelection | undefined, engine: Engine | null | undefined, workload: Workload,
  refusal: (selection: ModelSelection) => string | null): ModelSelection | undefined {
  if (!current || !engine || engine.enabled === false) return;
  const options = engine.models.options;
  const anchor = options.find(o => o.id === current.model);
  if (!anchor || anchor.orgBlocked || anchor.needsCliUpdate || refusal(current)) return;
  if (anchor.local || anchor.custom || current.model.includes("::") || /ollama|lmstudio|local/i.test(engine.driverKind))
    return { ...current };
  const candidates = options.filter(o => !o.orgBlocked && !o.needsCliUpdate && !o.custom && !o.local &&
    !o.id.includes("::") && !o.id.endsWith(":batch") && o.provider === anchor.provider);
  const levels = (o: Option) => EFFORT_LEVELS.filter(level => o.effortLevels?.includes(level));
  const strength = (o: Option) => {
    if (workload === "routine") return Number(o.id === engine.models.default);
    const effort = levels(o).at(-1);
    return tier(o) * 2 + Number(effort !== undefined && EFFORT_LEVELS.indexOf(effort) >= EFFORT_LEVELS.indexOf("high"));
  };
  const family = (o: Option) => o.id.split(/\d/)[0];
  const order = new Map<string, number>();
  for (const option of [anchor, ...candidates]) {
    if (!order.has(family(option))) order.set(family(option), order.size);
  }
  candidates.sort((a, b) => strength(b) - strength(a) ||
    order.get(family(a))! - order.get(family(b))! ||
    version(b).localeCompare(version(a), "en", { numeric: true }) ||
    Number(b.id === current.model) - Number(a.id === current.model));
  for (const option of candidates) {
    const offered = levels(option);
    const preferred = workload === "critical" ? offered.at(-1)
      : workload === "analysis" && offered.includes("high") ? "high" : undefined;
    const base = { instanceId: current.instanceId, model: option.id };
    if (preferred && preferred !== "none" && !refusal({ ...base, effort: preferred })) return { ...base, effort: preferred };
    if (!refusal(base)) return base;
  }
}
