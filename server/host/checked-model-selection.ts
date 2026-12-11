import { withAntigravityThinking } from "../drivers/antigravity-models.ts";
import { isEffortLevel, offeredEffortLevels } from "../../shared/wire.ts";
import type { ServerErrorBody } from "../../shared/server-text.ts";
import { isModelVariant, type ModelSelection } from "../contracts.ts";
import type { ProviderRegistry } from "../harness/registry.ts";
import type { hostedModelPolicy } from "../hosted-models.ts";
import { userError } from "../user-errors.ts";

export function createCheckedModelSelection({ registry, hostedModels, changing }: {
  registry: Pick<ProviderRegistry, "get">;
  hostedModels: ReturnType<typeof hostedModelPolicy>;
  changing(instanceId: string): boolean;
}) {
  return function checkedModelSelection(
    raw: unknown,
    current?: { selection: ModelSelection; busy: boolean },
    requireAvailableModel: boolean | "variant" = false,
    namedByBot = false,
  ): { ok: true; selection: ModelSelection } | ({ ok: false; status: number } & ServerErrorBody) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, status: 400, error: "modelSelection must be an object" };
    }
    const value = raw as { instanceId?: unknown; model?: unknown; effort?: unknown; variant?: unknown };
    if (typeof value.instanceId !== "string" || !value.instanceId.trim()) {
      return { ok: false, status: 400, error: "modelSelection.instanceId is required" };
    }
    if (typeof value.model !== "string" || !value.model.trim()) {
      return { ok: false, status: 400, error: "modelSelection.model is required" };
    }
    const named: ModelSelection = {
      instanceId: value.instanceId.trim(),
      model: value.model.trim(),
    };
    const selection = namedByBot ? withAntigravityThinking(registry.get(named.instanceId), named, value.effort !== undefined || value.variant !== undefined) : named;
    if (hostedModels && !hostedModels.allows(selection)) return { ok: false, status: 400, error: hostedModels.error() };
    if (value.effort !== undefined) {
      if (!isEffortLevel(value.effort)) {
        return { ok: false, status: 400, error: `effort "${String(value.effort)}" is not recognized` };
      }
      selection.effort = value.effort;
    }
    if (value.variant !== undefined) {
      if (!isModelVariant(value.variant)) {
        return { ok: false, status: 400, error: "variant must be a non-empty model variant ID" };
      }
      if (value.effort !== undefined) {
        return { ok: false, status: 400, error: "choose either a model variant or an effort level" };
      }
      selection.variant = value.variant;
    }
    const modelChanged = current && (selection.instanceId !== current.selection.instanceId || selection.model !== current.selection.model);
    if (current?.busy && modelChanged) {
      return { ok: false, status: 409, ...userError("serverError.model.botBusy") };
    }
    const target = registry.get(selection.instanceId);
    if (changing(selection.instanceId)) {
      return { ok: false, status: 409, ...userError("serverError.model.accountUpdating") };
    }
      // Free-form model ids: custom engines accept ids outside their catalog, and some drivers learn the catalog only at turn start.
    if (requireAvailableModel) {
      if (!target) {
        return { ok: false, status: 400, error: `model instance "${selection.instanceId}" is unavailable` };
      }
      if (requireAvailableModel === "variant") {
        const options = target.models.options.filter(option => option.id === selection.model);
        const option = options[0];
        if (!target.adapter.capabilities.strictModelVariants || !target.enabled || target.modelsUnconfirmed || value.instanceId !== selection.instanceId || value.model !== selection.model ||
            !selection.variant || options.length !== 1 || option.orgBlocked || option.needsCliUpdate ||
            !option.variants?.some(variant => variant.id === selection.variant)) {
          return { ok: false, status: 400, error: "Choose a variant advertised for this model by the selected engine" };
        }
      }
      const offered =
        selection.model === target.models.default ||
        target.models.options.some((option) => option.id === selection.model);
      if (!offered) {
        return {
          ok: false,
          status: 400,
          error: `model "${selection.model}" is not offered by instance "${selection.instanceId}"`,
        };
      }
    }
    const allowed: readonly string[] = offeredEffortLevels(target, selection.model);
    if (target && selection.effort !== undefined && !allowed.includes(selection.effort)) {
      return { ok: false, status: 400, error: `effort "${selection.effort}" is not offered by this bot's engine` };
    }
    if (target && selection.variant !== undefined && !target.adapter.capabilities.modelVariants) {
      return { ok: false, status: 400, error: "model variants are not offered by this bot's engine" };
    }
    return { ok: true, selection };
  };
}
