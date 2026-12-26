import { join } from "node:path";
import { defaultDataDir } from "../data-dir.ts";
import { createPhotonClient, type PhotonClient } from "./photon.ts";
import { lineRegistry } from "./line-registry.ts";

export type LineService = {
  client: PhotonClient;
  registry: ReturnType<typeof lineRegistry>;
  orderFor?: string;
  inventory: ReadonlyMap<string, string>;
  pool?: ReadonlySet<string>;
};
const apiKey = process.env.PHOTON_API_KEY;
delete process.env.PHOTON_API_KEY;
const projectId = process.env.PHOTON_PROJECT_ID;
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

export function configuredLines() {
  if (!apiKey || !projectId) return;
  if (!service) {
    const raw = process.env.STARTUPBOT_PHOTON_INVENTORY;
    const inventory = new Map<string, string>();
    if (raw) {
      for (const pair of raw.split(",")) {
        const match = /^([\w-]+)=(\+[1-9]\d{5,14})$/.exec(pair.trim());
        if (!match || inventory.has(match[1]!) || [...inventory.values()].includes(match[2]!)) throw new Error("invalid_inventory");
        inventory.set(match[1]!, match[2]!);
      }
    }
    const pool = parseDedicatedPool(process.env.STARTUPBOT_PHOTON_POOL, inventory);
    const client = createPhotonClient({ projectId, apiKey });
    const registry = lineRegistry(join(defaultDataDir(), "texting-lines.sqlite"), projectId);
    service = { client, registry, inventory, pool, orderFor: process.env.STARTUPBOT_PHOTON_ORDER_FOR };
  }
  return service;
}
