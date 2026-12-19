// Modified for StartupBot.
// The ACP driver's config decode, moved out of core.ts (file-size ratchet).
export interface AcpConfig {
  cli: string; fullAuto: boolean; workspace?: string;
  /** Custom ACP only: the complete version probe command, including arguments. */ versionCommand?: string;
  /** Custom ACP only: the agent advertises a `steer` command and answers `/steer <text>` during a turn as Hermes does. */ steer?: boolean;
}

export function decodeAcpConfig(defaultCli: string) {
  return (raw: unknown): AcpConfig => {
    const o = (raw ?? {}) as Record<string, unknown>;
    return {
      cli: typeof o.cli === "string" ? o.cli : defaultCli,
      fullAuto: o.fullAuto === true,
      workspace: typeof o.workspace === "string" ? o.workspace : undefined,
    };
  };
}
