import { join } from "node:path";
import { defaultDataDir } from "../data-dir.ts";
import { createLinqClient } from "./linq.ts";
import type { PhotonClient } from "./photon.ts";
import { lineRegistry } from "./line-registry.ts";

export type LineService = {
  source?: "linq";
  client: Pick<PhotonClient, "listLines" | "isAssigned" | "incoming" | "reply" | "delivery"> & Partial<PhotonClient>;
  registry: ReturnType<typeof lineRegistry>;
  orderFor?: string;
  inventory: ReadonlyMap<string, string>;
  pool?: ReadonlySet<string>;
};
const apiKey = process.env.LINQ_API_KEY;
const approvedNumbers = process.env.STARTUPBOT_LINQ_POOL;
delete process.env.LINQ_API_KEY;
delete process.env.STARTUPBOT_LINQ_POOL;
delete process.env.PHOTON_API_KEY;
let service: LineService | undefined;
// Operators explicitly reserve these numbers for automatic allocation. Never adopt unrelated project lines.
export function parseDedicatedPool(raw: string | undefined, inventory: ReadonlyMap<string, string>) {
  if (raw === undefined) return undefined;
  const pool = new Set<string>();
  for (const value of raw.split(",")) {
    const number = value.trim();
    if (!/^\+[1-9]\d{7,14}$/.test(number) || pool.has(number) || [...inventory.values()].includes(number)) {
      throw new Error("invalid_pool");
    }
    pool.add(number);
  }
  return pool;
}

export function configuredLines(): LineService | undefined {
  if (!apiKey || !approvedNumbers) return;
  if (!service) {
    const inventory = new Map<string, string>();
    const pool = parseDedicatedPool(approvedNumbers, inventory);
    if (!pool?.size) return;
    const client = createLinqClient(apiKey, pool);
    // Keep existing reservations isolated. A different transport requires fresh pairing and consent.
    const registry = lineRegistry(join(defaultDataDir(), "texting-lines.sqlite"), "linq:v3");
    service = { source: "linq", client, registry, inventory, pool };
  }
  return service;
}
