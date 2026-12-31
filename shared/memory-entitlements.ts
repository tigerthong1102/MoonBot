/** Storage quotas use decimal megabytes. */
export const memoryPlans = { free: 2000, ai: 5000, aiPlus: 10000, pro: 20000 } as const;
type MemoryGrant = { until?: number } & ({ plan: keyof typeof memoryPlans } |
  { plan: "storage"; mb: number } | { plan: "cloud"; mb?: number });

export function memoryEntitlements(grants: readonly MemoryGrant[] = [], now = Date.now(), cloudEnabled = false) {
  let base: number = memoryPlans.free, extra = 0, cloud = 0;
  for (const grant of grants) {
    if (grant.until !== undefined && (!Number.isSafeInteger(grant.until) || grant.until <= now)) continue;
    if (grant.plan === "storage" || grant.plan === "cloud") {
      const mb = grant.mb ?? (grant.plan === "cloud" ? 50000 : 0);
      if (!Number.isSafeInteger(mb) || mb <= 0) continue;
      if (grant.plan === "storage") extra += mb;
      else if (cloudEnabled) cloud += mb;
    } else if (Object.hasOwn(memoryPlans, grant.plan)) base = Math.max(base, memoryPlans[grant.plan]);
  }
  return { localBytes: Math.min(base + extra, 100000) * 1000000, cloudBytes: Math.min(cloud, 100000) * 1000000 };
}

export function memoryAllowance(grants: readonly MemoryGrant[] = [], now = Date.now()) {
  return memoryEntitlements(grants, now).localBytes;
}
