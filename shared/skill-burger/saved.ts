// Modified for StartupBot.
/** Workflows stay scoped to the originating bot unless explicitly shared. */
import type { LayerKind } from "./layers.ts";

export interface SavedWorkflowLayer {
  kind: LayerKind;
  app?: string;
  label: string;
  id?: string;
  /** A decide step's cases. */
  cases?: string[];
  /** The case of a decide step this step belongs to. */
  on?: { decide: string; case: string };
}
export interface SavedWorkflow {
  name: string;
  summary: string;
  /** Revision of the instructions and executable workflow, used to reject stale edits. */
  sha256: string;
  savedAt: string;
  layers: SavedWorkflowLayer[];
  args: string[];
  /** The bot it was made with; unknown for one whose bot is gone. */
  botId?: string;
  everyChat: boolean;
  /** Whether the person reading the list may rename or remove it: whoever saved it, or an admin. */
  canChange?: boolean;
}

export const burgerSource = (botId: string) => `skill-burger:${botId}`;
export function burgerBotOf(source: string): string | undefined {
  return source.startsWith("skill-burger:") ? source.slice("skill-burger:".length) || undefined : undefined;
}
export const isBurgerSource = (source: string | undefined) => Boolean(source?.startsWith("skill-burger"));
