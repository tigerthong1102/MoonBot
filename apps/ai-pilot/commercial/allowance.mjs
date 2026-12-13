export const sandboxKeyLimit = 200000;
export const sandboxTotalLimit = 600000;
export function keyLimit(s, g) {
  return s.environment === "sandbox" ? sandboxKeyLimit : g.credits;
}

export function enabledModels(s, models, routes = s.availableModels?.() ?? models) {
  return models.filter(
    (model) =>
      routes.includes(model) && !s.get("SELECT 1 FROM ai_controls WHERE scope=? AND paused=1", "model:" + model),
  );
}
export function windowsFor(s,g) {
  const p = s.catalog.read(g.revision).plans.find((row) => row.id === g.plan);
  return s.catalog.windowBalances(g,p);
}

export function spendable(s, g, models, windows=windowsFor(s,g)) {
  if (g.frozen || g.state !== "active" || !models.length) return 0;
  const paused = (scope) => s.get("SELECT paused FROM ai_controls WHERE scope=?", scope)?.paused;
  if (paused("inference") !== 0 || paused("owner:" + g.owner)) return 0;
  const key = s.get("SELECT cap,state FROM ai_keys WHERE grantId=?", g.id);
  if (key && key.state !== "ready") return 0;
  if (
    !key &&
    (paused("provision") !== 0 ||
      (s.environment === "sandbox" &&
        s.get("SELECT coalesce(sum(cap),0) n FROM ai_keys").n + keyLimit(s, g) > sandboxTotalLimit))
  )
    return 0;
  const remaining = Math.min(g.credits, g.ceiling ?? g.credits, key?.cap ?? keyLimit(s, g)) - g.spent;
  return Math.max(0, Math.min(remaining, ...windows.map((row) => row.remaining)));
}
