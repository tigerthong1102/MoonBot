export const sandboxKeyLimit = 200000;
export const sandboxTotalLimit = 600000;
export function keyLimit(s, g) {
  if (s.environment !== "sandbox") return g.credits;
  return Math.min(sandboxKeyLimit, g.credits, s.sandboxKeyLimits?.[g.plan] ?? sandboxKeyLimit);
}

export function enabledModels(s, models, routes = s.availableModels?.() ?? models) {
  const live = new Set(routes);
  const paused = new Set(s.all("SELECT scope FROM ai_controls WHERE paused=1 AND scope LIKE 'model:%'").map(r => r.scope.slice(6)));
  return (models[0] === "*" ? routes : models).filter(model => model !== "*" && live.has(model) && !paused.has(model));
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
