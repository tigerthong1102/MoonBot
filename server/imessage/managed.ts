import { join } from "node:path";
import { defaultDataDir } from "../data-dir.ts";
import { createPhotonClient, type PhotonClient } from "./photon.ts";
import { lineRegistry } from "./line-registry.ts";

export type LineService = {
  client: PhotonClient;
  registry: ReturnType<typeof lineRegistry>;
  orderFor?: string;
  inventory: ReadonlyMap<string, string>;
};
const apiKey = process.env.PHOTON_API_KEY;
delete process.env.PHOTON_API_KEY;
const projectId = process.env.PHOTON_PROJECT_ID;
let service: LineService | undefined;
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
    const client = createPhotonClient({ projectId, apiKey });
    const registry = lineRegistry(join(defaultDataDir(), "texting-lines.sqlite"), projectId);
    service = { client, registry, inventory, orderFor: process.env.STARTUPBOT_PHOTON_ORDER_FOR };
  }
  return service;
}
