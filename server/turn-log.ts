// Modified for StartupBot.
export interface TurnStartLog {
  botId: string;
  images: number;
  depth: number;
  card: boolean;
  spoken: boolean;
}

/** Spoken words never reach the log: this turn or its message came in on a call. */
export function spokenTurn(via: string | undefined, messageVia: string | undefined, lineIds: ReadonlySet<string>, messages: readonly { id: string; via?: string }[]): boolean {
  return via === "call" || messageVia === "call" || (lineIds.size > 0 && messages.some((message) => lineIds.has(message.id) && message.via === "call"));
}

export function turnStartLogLine(turn: TurnStartLog): string {
  const input = turn.spoken ? "spoken" : "typed";
  return `[omb-turn] bot=${turn.botId} input=${input} images=${turn.images} depth=${turn.depth} card=${turn.card}`;
}
